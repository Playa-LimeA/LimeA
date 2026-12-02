import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type ServerResponse } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright';
import type { DesktopApi } from '../src/shared/contracts/app.ts';
import { protocolStream } from './fixtures/model-protocol-stream.ts';

declare const window: Window & { limea: DesktopApi };

async function waitForReady(page: Page) {
  await page.evaluate(async () => {
    const ready = Promise.withResolvers<void>();
    const accept = (state: { phase: string }) => {
      if (state.phase === 'shell-ready') ready.resolve();
      else if (['failed', 'quitting'].includes(state.phase)) ready.reject(new Error('宿主未就绪'));
    };
    const unsubscribe = window.limea.onStartupStateChanged(accept);
    const timeout = setTimeout(() => ready.reject(new Error('宿主就绪超时')), 15_000);
    try {
      accept(await window.limea.getStartupState());
      await ready.promise;
    } finally {
      clearTimeout(timeout);
      unsubscribe();
    }
  });
  await page.locator('.chat-composer-model-trigger').waitFor();
}

test('数学公式与图片流式渲染、排版与持久历史回放', { timeout: 90_000 }, async (t) => {
  const profile = await mkdtemp(join(tmpdir(), 'limea-markdown-math-'));
  const received = Promise.withResolvers<ServerResponse>();
  let requestCount = 0;
  const image = await readFile(resolve('tests/fixtures/test-image.png'));
  const imageUrl = 'https://images.limea.test/example.png';
  const server = createServer(async (request, response) => {
    await Array.fromAsync(request);
    requestCount += 1;
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.flushHeaders();
    received.resolve(response);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    LIMEA_USER_DATA_DIR: profile,
    LIMEA_SKIP_FIRST_LAUNCH: '1',
    LIMEA_DISABLE_SANDBOX_SETUP: '1',
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_RENDERER_URL;
  let application: ElectronApplication | undefined;
  const errors: string[] = [];
  const processOutput: string[] = [];
  const failedFonts: string[] = [];
  const imageDiagnostics: string[] = [];
  // 内容安全策略拦截的资源不会产生 requestfailed，只能从控制台错误里发现。
  const cspViolations: string[] = [];
  const launch = async () => {
    application = await electron.launch({
      executablePath: createRequire(import.meta.url)('electron') as string,
      args: [resolve(process.env['LIMEA_TEST_APP_DIR'] ?? '.')],
      env,
    });
    application
      .process()
      .stdout?.on('data', (chunk: Buffer) => processOutput.push(chunk.toString()));
    application
      .process()
      .stderr?.on('data', (chunk: Buffer) => processOutput.push(chunk.toString()));
    const page = await application.firstWindow();
    page.setDefaultTimeout(10_000);
    // 模拟普通 HTTPS 图片，不依赖外网，也不绕过实际应用的内容安全策略。
    await page.route(imageUrl, async (route) => {
      imageDiagnostics.push(`fixture: ${route.request().url()}`);
      await route.fulfill({ contentType: 'image/png', body: image });
    });
    page.on('console', (message) => {
      if (message.type() === 'error' && message.text().includes(imageUrl))
        imageDiagnostics.push(message.text());
      if (message.text().includes('Content Security Policy')) cspViolations.push(message.text());
    });
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('requestfailed', (request) => {
      if (request.resourceType() === 'font') failedFonts.push(request.url());
      if (request.resourceType() === 'image')
        imageDiagnostics.push(`${request.url()}: ${request.failure()?.errorText}`);
    });
    await waitForReady(page);
    return page;
  };
  try {
    let page = await launch();
    await page.evaluate(
      async (baseURL) => {
        const channel = (await window.limea.listModelServices())
          .flatMap((vendor) => vendor.channels)
          .find((entry) => entry.providerId === 'deepseek')!;
        await window.limea.saveModelSettings({
          name: '公式回归',
          providerId: 'deepseek',
          protocol: 'chat-completions',
          defaultOfferingId: channel.defaultOfferingId,
          models: [{ offeringId: channel.defaultOfferingId, settings: { maxOutputTokens: 8192 } }],
          apiKey: 'local-math-test-only',
          baseURL,
        });
      },
      `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    );
    await page.reload();
    await waitForReady(page);
    await page.waitForFunction(
      () =>
        document.querySelector<HTMLTextAreaElement>('.cy-composer textarea')?.disabled === false,
    );
    await page.locator('.cy-composer textarea').fill('验证数学公式');
    await page.locator('.cy-composer textarea').press('Enter');
    const response = await received.promise;
    let content = '';
    const append = (chunk: string) => {
      content += chunk;
      response.write(protocolStream('chat-completions', { chunks: [chunk], finish: false }));
    };
    const markdown = () => page.locator('.chat-assistant-content .chat-markdown');

    await t.test('新字按顺序淡入，后续分片保留已开始的过渡', async () => {
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      append('abc');
      const paragraph = markdown().locator('p').first();
      await paragraph.getByText('c', { exact: true }).waitFor();
      await paragraph.evaluate(async (element) => {
        await Promise.all(element.getAnimations({ subtree: true }).map((fade) => fade.finished));
        // 在浏览器开始绘制新字时固定观察时刻，断言不依赖测试机的帧率。
        element.addEventListener('transitionrun', function freeze(event) {
          const letter = event.target;
          if (!(letter instanceof HTMLElement) || letter.textContent !== 'd') return;
          element.removeEventListener('transitionrun', freeze);
          const fade = letter.getAnimations()[0]!;
          fade.pause();
          fade.currentTime = fade.effect!.getTiming().delay + 64;
        });
      });
      append('defghi');
      const fourth = paragraph.getByText('d', { exact: true });
      await page.waitForFunction(() => {
        const letter = document.querySelector(
          '.chat-assistant-content p [data-sd-animate]:nth-child(4)',
        );
        return letter?.getAnimations()[0]?.playState === 'paused';
      });
      const timings = await paragraph.locator('[data-sd-animate]').evaluateAll((letters) =>
        letters.slice(3).map((letter) => {
          const style = getComputedStyle(letter);
          return [
            style.transitionDuration,
            style.transitionTimingFunction,
            parseFloat(style.transitionDelay),
          ];
        }),
      );
      assert.deepEqual(
        timings,
        [0, 24, 48, 72, 96, 120].map((ms) => [
          '0.3s',
          'cubic-bezier(0.22, 0.61, 0.36, 1)',
          ms / 1000,
        ]),
      );
      const opacity = () => fourth.evaluate((letter) => Number(getComputedStyle(letter).opacity));
      const partialOpacity = await opacity();
      assert.ok(partialOpacity > 0 && partialOpacity < 1, '新字仍处于淡入过程');
      append('。');
      await paragraph.getByText('。', { exact: true }).waitFor();
      assert.ok(Math.abs((await opacity()) - partialOpacity) < 0.01, '新分片不截断正在淡入的字');
      await page.emulateMedia({ reducedMotion: 'reduce' });
      assert.equal(await opacity(), 1);
      await page.emulateMedia({ reducedMotion: 'no-preference' });
    });

    await t.test('助手正文的段落、标题和列表沿用消息排版设置', async () => {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      append(
        '\n\n## 周末出行计划\n\n' +
          '建议把主要行程放在上午，下午留给散步和休息。市区景点之间步行即可，带一把轻便的伞就够了。\n\n' +
          '如果天气不好，可以把公园换成博物馆。两条路线都能从车站出发，返程也方便。\n\n' +
          '### 上午安排\n\n' +
          '- **09:30** 从车站出发，沿河步行到公园。\n' +
          '- **11:00** 找一家附近的咖啡店休息。\n' +
          '  - 下雨时可以直接去博物馆。\n\n' +
          '出发前把 `trip/weekend.md` 下载到手机，再加上 `offline` 标记。\n\n' +
          '| 接口 | 单价 |\n| --- | --- |\n| 企业模糊搜索 | ¥0.10/次 |\n| 企业工商信息 | ¥0.20/次 |\n\n',
      );
      const reply = markdown();
      const title = reply.getByRole('heading', { name: '周末出行计划' });
      await title.waitFor();
      await reply.getByText('企业工商信息', { exact: true }).waitFor();
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      assert.equal(await reply.evaluate((element) => element.classList.contains('typeset')), true);

      const layout = await reply.evaluate((element) => {
        const typography = {
          '--ui-message-font-size': '20px',
          '--ui-message-line-height': '1.9',
          '--ui-message-block-space': '14px',
          '--ui-message-heading-space-before': '22px',
          '--ui-message-heading-space-after': '9px',
          '--foreground': 'rgb(24, 32, 48)',
          '--primary-ink': 'rgb(90, 120, 200)',
        };
        const style = (selector: string) => getComputedStyle(element.querySelector(selector)!);
        const { style: overrides } = document.documentElement;
        const previous = Object.keys(typography).map((name) => ({
          name,
          value: overrides.getPropertyValue(name),
          priority: overrides.getPropertyPriority(name),
        }));
        for (const [name, value] of Object.entries(typography)) overrides.setProperty(name, value);
        try {
          const firstItem = element.querySelector('h3 + ul > li')!.getBoundingClientRect();
          const heading = element.querySelector('h3')!.getBoundingClientRect();
          return {
            fontSize: style('h2 + p').fontSize,
            lineHeight: style('h2 + p').lineHeight,
            fontFamily: getComputedStyle(element).fontFamily,
            parentFontFamily: getComputedStyle(element.parentElement!).fontFamily,
            paragraphSpace: style('h2 + p + p').marginBlockStart,
            headingBefore: style('h2').marginBlockStart,
            headingAfter: style('h2 + p').marginBlockStart,
            listAfterHeading: style('h3 + ul').marginBlockStart,
            firstItemGap: firstItem.top - heading.bottom,
            paragraphAfterList: style('ul + p').marginBlockStart,
            itemPadding: style('li').paddingBlockStart,
            listPosition: style('ul').listStylePosition,
            listMarker: style('ul').listStyleType,
            listIndent: parseFloat(style('ul').paddingInlineStart),
            nestedMarker: style('ul ul').listStyleType,
            inlineCode: Array.from(element.querySelectorAll('code.chat-inline-code'), (code) => {
              const { backgroundColor, color, paddingBlockStart, paddingInlineStart } =
                getComputedStyle(code);
              return { backgroundColor, color, paddingBlockStart, paddingInlineStart };
            }),
          };
        } finally {
          for (const { name, value, priority } of previous) {
            overrides.setProperty(name, value, priority);
          }
        }
      });
      const { fontFamily, parentFontFamily, inlineCode, ...spacing } = layout;
      assert.equal(fontFamily, parentFontFamily);
      assert.deepEqual(spacing, {
        fontSize: '20px',
        lineHeight: '38px',
        paragraphSpace: '14px',
        headingBefore: '22px',
        headingAfter: '9px',
        listAfterHeading: '9px',
        firstItemGap: 9,
        paragraphAfterList: '14px',
        itemPadding: '0px',
        listPosition: 'outside',
        listMarker: 'disc',
        listIndent: 30,
        nestedMarker: 'circle',
      });
      assert.equal(inlineCode.length, 2);
      for (const code of inlineCode) {
        assert.equal(code.color, 'rgb(24, 32, 48)');
        assert.notEqual(code.backgroundColor, 'rgba(0, 0, 0, 0)');
        assert.ok(parseFloat(code.paddingBlockStart) > 0);
        assert.ok(parseFloat(code.paddingInlineStart) > 0);
      }
      await mkdir(resolve('artifacts'), { recursive: true });
      const tableWrapper = reply.locator('[data-streamdown="table-wrapper"]');
      await page.mouse.move(4, 4);
      const tableRest = await tableWrapper.evaluate(async (wrapper) => {
        const toolbar = wrapper.querySelector<HTMLElement>(':scope > div:first-child')!;
        const box = wrapper.querySelector<HTMLElement>(':scope > div:last-child')!;
        const table = box.querySelector('table')!;
        await Promise.all(toolbar.getAnimations().map((animation) => animation.finished));
        return {
          topOffset: box.getBoundingClientRect().top - wrapper.getBoundingClientRect().top,
          innerTableOffset: table.getBoundingClientRect().top - box.getBoundingClientRect().top,
          opacity: getComputedStyle(toolbar).opacity,
        };
      });
      assert.equal(tableRest.topOffset, 0, '表格工具栏不占用表格上方的文档流高度');
      assert.ok(tableRest.innerTableOffset <= 2, '表格外框内侧顶部不叠加段落外边距');
      assert.equal(tableRest.opacity, '0');
      await tableWrapper.hover();
      await page.waitForFunction(() => {
        const toolbar = document.querySelector(
          '.chat-markdown [data-streamdown="table-wrapper"] > div:first-child',
        );
        return toolbar ? getComputedStyle(toolbar).opacity === '1' : false;
      });
      await page.mouse.move(4, 4);
      await reply.scrollIntoViewIfNeeded();
      const bounds = (await reply.boundingBox())!;
      const { y } = (await title.boundingBox())!;
      await page.screenshot({
        animations: 'disabled',
        clip: {
          x: bounds.x - 12,
          y: y - 8,
          width: bounds.width + 24,
          height: bounds.y + bounds.height - y + 20,
        },
        path: resolve('artifacts/markdown-typeset-reply.png'),
      });
    });

    await t.test('未闭合块公式提前排版，半个命令恢复后不残留错误节点', async () => {
      append('行内公式 $e^{i\\pi}+1=0$。\n\n$$\n\\frac{1}{');
      await markdown().locator('.katex-error').waitFor();
      assert.equal(await markdown().locator('.katex').count(), 1);
      append('2}');
      await markdown().locator('.katex-display .katex').waitFor();
      assert.equal(await markdown().locator('.katex').count(), 2);
      assert.equal(await markdown().locator('.katex-error').count(), 0);
      assert.equal(await page.getByRole('button', { name: '停止', exact: true }).count(), 1);
      assert.equal(
        await markdown().locator('.katex-display annotation').textContent(),
        '\\frac{1}{2}',
      );
      await mkdir(resolve('artifacts'), { recursive: true });
      await markdown().screenshot({ path: resolve('artifacts/markdown-math-streaming.png') });
    });

    await t.test('公式与代码、转义金额、文件引用和错误公式共存', async () => {
      append('\n$$\n\n比较：\n\n$$\n\\sum_{j<k} x_j > 0\n$$\n\n');
      append('矩阵：\n\n$$\n\\begin{bmatrix}1 & 2 \\\\ 3 & 4\\end{bmatrix}\n$$\n\n');
      append('带编号的短公式：\n\n$$\nE=mc^2\\tag{A.12}\n$$\n\n');
      append(
        `长公式：\n\n$$\n${Array.from({ length: 60 }, (_, index) => `x_{${index}}`).join(' + ')}\\tag{1}\n$$\n\n`,
      );
      append('金额 \\$5 到 \\$10；单个金额 $20。\n\n');
      append(
        '行内代码 `$x^2$` 与路径 `src/example.ts`。\n\n```text\n$$x^2$$\n```\n\n[源码](src/example.ts#L2)\n\n',
      );
      append('错误公式：\n\n$$\n\\frac{1}{\n$$\n\n后续正文仍然可读。');
      await markdown().getByText('后续正文仍然可读。', { exact: true }).waitFor();
      await markdown()
        .locator('.chat-code-block [data-streamdown="code-block-body"] code')
        .waitFor();
      assert.equal(await markdown().locator('.katex').count(), 6);
      assert.equal(await markdown().locator('.katex-error').count(), 1);
      assert.equal(await markdown().locator('.chat-code-block .katex').count(), 0);
      assert.match(await markdown().locator('.chat-code-block').textContent(), /\$\$x\^2\$\$/);
      assert.equal(await markdown().locator('p > code').filter({ hasText: '$x^2$' }).count(), 1);
      assert.equal(
        await markdown()
          .locator('code.chat-file-token')
          .filter({ hasText: 'src/example.ts' })
          .count(),
        1,
      );
      const money = markdown().locator('p').filter({ hasText: '金额 $5 到 $10；单个金额 $20。' });
      assert.equal(await money.count(), 1);
      assert.equal(await money.locator('.katex').count(), 0);
      assert.equal(
        await markdown()
          .getByRole('link', { name: '打开文件引用：src/example.ts:2', exact: true })
          .count(),
        1,
      );
      assert.deepEqual(await markdown().locator('.katex annotation').allTextContents(), [
        'e^{i\\pi}+1=0',
        '\\frac{1}{2}',
        '\\sum_{j<k} x_j > 0',
        '\\begin{bmatrix}1 & 2 \\\\ 3 & 4\\end{bmatrix}',
        'E=mc^2\\tag{A.12}',
        Array.from({ length: 60 }, (_, index) => `x_{${index}}`).join(' + ') + '\\tag{1}',
      ]);
    });

    const assertImageLoaded = async () => {
      await markdown().locator('img[alt="LimeA 示例图片"]').waitFor({ state: 'attached' });
      await page.waitForFunction(() => {
        const image = document.querySelector<HTMLImageElement>(
          '.chat-markdown img[alt="LimeA 示例图片"]',
        );
        return image?.complete;
      });
      assert.ok(
        await markdown()
          .locator('img[alt="LimeA 示例图片"]')
          .evaluate((image: HTMLImageElement) => image.naturalWidth > 0),
        imageDiagnostics.join('\n'),
      );
      await markdown()
        .getByRole('img', { name: 'LimeA 示例图片', exact: true })
        .scrollIntoViewIfNeeded();
      const size = await markdown()
        .getByRole('img', { name: 'LimeA 示例图片', exact: true })
        .evaluate((element) => {
          const content = element.closest('.chat-markdown')!.getBoundingClientRect();
          const image = element.getBoundingClientRect();
          return { width: image.width, overflow: image.right - content.right };
        });
      assert.ok(size.width > 0);
      assert.ok(size.overflow <= 2, '图片不能撑出正文');
    };

    await t.test('图片语法分段完成后直接在正文展示，代码示例保持原文', async () => {
      try {
        append('\n\n图片示例：\n\n![LimeA 示例图片](');
        append(`${imageUrl})\n\n`);
        append('语法示例：`![图片说明](图片直链)`。\n\n图片后继续解释。');
        await assertImageLoaded();
        assert.equal(await markdown().locator('img[alt="LimeA 示例图片"]').count(), 1);
        assert.equal(
          await markdown().locator('code').filter({ hasText: '![图片说明](图片直链)' }).count(),
          1,
        );
        await markdown().getByText('图片后继续解释。', { exact: true }).waitFor();
      } catch (error) {
        await page.screenshot({ path: resolve('artifacts/markdown-inline-image-failure.png') });
        await writeFile(
          resolve('artifacts/markdown-inline-image-failure.html'),
          await markdown().innerHTML(),
        );
        throw error;
      } finally {
        response.end(protocolStream('chat-completions', { chunks: [] }));
        await page.getByRole('button', { name: '停止', exact: true }).waitFor({ state: 'hidden' });
      }
      await markdown().locator('[data-sd-animate]').first().waitFor({ state: 'detached' });
      const completedTable = markdown().locator('[data-streamdown="table-wrapper"]');
      await completedTable.scrollIntoViewIfNeeded();
      await completedTable.hover();
      await completedTable
        .locator(':scope > div:first-child button[title="Download table"]')
        .click();
      await completedTable.getByRole('button', { name: 'CSV' }).waitFor();
      await completedTable.screenshot({
        animations: 'disabled',
        path: resolve('artifacts/markdown-table-hover.png'),
      });
      await page.mouse.click(4, 4);
      assert.equal(await markdown().locator('.katex').count(), 6);
      await markdown()
        .getByRole('img', { name: 'LimeA 示例图片', exact: true })
        .scrollIntoViewIfNeeded();
      await page.screenshot({ path: resolve('artifacts/markdown-inline-image.png') });
    });

    await t.test('离线字体加载、窄窗口长公式滚动和正文样式继承', async () => {
      await application!.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0]!.setBounds({ width: 1000, height: 800 }),
      );
      const collapse = page.getByRole('button', { name: '收起右侧栏', exact: true });
      if (await collapse.count()) await collapse.click();
      await page.evaluate(async () => {
        await document.fonts.ready;
        await Promise.all(
          document.body.getAnimations({ subtree: true }).map((animation) => animation.finished),
        );
      });
      const font = await markdown()
        .locator('.katex')
        .first()
        .evaluate((element) => {
          const faces = Array.from(document.fonts).filter((face) => face.family.includes('KaTeX'));
          return {
            family: getComputedStyle(element).fontFamily,
            mathmlPosition: getComputedStyle(element.querySelector('.katex-mathml')!).position,
            // fonts.check() 对从未发起的字体同样返回 true，只能核对真实加载状态。
            loaded: faces.filter((face) => face.status === 'loaded').map((face) => face.family),
            failed: faces.filter((face) => face.status === 'error').map((face) => face.family),
          };
        });
      assert.match(font.family, /KaTeX_Main/);
      assert.equal(font.mathmlPosition, 'absolute', '辅助数学表示不可重复显示');
      assert.ok(font.loaded.length > 0, 'KaTeX 字体没有真正加载');
      assert.deepEqual(font.failed, [], 'KaTeX 字体加载失败');
      assert.deepEqual(failedFonts, []);
      assert.deepEqual(cspViolations, [], `内容安全策略拦截了资源：${cspViolations.join('\n')}`);
      const long = markdown().locator('.katex-display').last();
      await long.scrollIntoViewIfNeeded();
      const size = await long.evaluate((element) => {
        element.scrollLeft = 100;
        return {
          client: element.clientWidth,
          scroll: element.scrollWidth,
          left: element.scrollLeft,
          overflow: getComputedStyle(element).overflowX,
        };
      });
      assert.ok(size.scroll > size.client);
      assert.ok(size.left > 0);
      assert.equal(size.overflow, 'auto');
      const numbered = markdown()
        .locator('.katex-display')
        .filter({ has: page.locator('.tag') });
      assert.equal(await numbered.count(), 2);
      for (const left of [false, true]) {
        const layouts = await numbered.evaluateAll(
          (elements, left) =>
            elements.map((element) => {
              // leqno 是 KaTeX 的左编号布局类；不改变公式源内容。
              element.classList.toggle('leqno', left);
              element.scrollLeft = left ? 0 : element.scrollWidth;
              const expression = element
                .querySelector('.chat-math-expression')!
                .getBoundingClientRect();
              const tag = element.querySelector('.tag')!.getBoundingClientRect();
              const container = element.getBoundingClientRect();
              return {
                gap: left ? expression.left - tag.right : tag.left - expression.right,
                centered: Math.abs(
                  (expression.left + expression.right) / 2 - (container.left + container.right) / 2,
                ),
              };
            }),
          left,
        );
        assert.ok(
          layouts.every(({ gap }) => gap >= 10),
          '编号与公式本体至少保留可见间距',
        );
        assert.ok(layouts[0]!.centered <= 1, '短公式在左右编号下均保持居中');
      }
      await numbered.evaluateAll((elements) =>
        elements.forEach((element) => element.classList.remove('leqno')),
      );
      await numbered
        .first()
        .screenshot({ path: resolve('artifacts/markdown-math-numbered-short.png') });
      await long.evaluate((element) => {
        element.scrollLeft = element.scrollWidth;
      });
      await long.screenshot({ path: resolve('artifacts/markdown-math-numbered-long.png') });
      const overflow = await markdown().evaluate((element) => {
        const formula = element.querySelectorAll('.katex-display');
        const right = element.getBoundingClientRect().right;
        return {
          content: element.scrollWidth - element.clientWidth,
          formula: Math.max(
            ...[...formula].map((node) => node.getBoundingClientRect().right - right),
          ),
        };
      });
      assert.ok(overflow.content <= 2, `长公式不能撑宽正文：${overflow.content}`);
      assert.ok(overflow.formula <= 2, `公式滚动区域不能超出正文：${overflow.formula}`);
      await assertImageLoaded();
      await markdown().locator('.katex').first().scrollIntoViewIfNeeded();
      const colors = await markdown().evaluate((element) => ({
        text: getComputedStyle(element).color,
        formula: getComputedStyle(element.querySelector('.katex')!).color,
      }));
      assert.equal(colors.formula, colors.text);
      await page.screenshot({ path: resolve('artifacts/markdown-math-desktop.png') });
      const sizes = await markdown().evaluate(async (element) => {
        const inline = element.querySelector('p .katex')!;
        const block = element.querySelector('.katex-display .katex')!;
        const paragraph = inline.closest('p')!;
        const size = (node: Element) => parseFloat(getComputedStyle(node).fontSize);
        const readSizes = () => ({
          body: size(paragraph),
          inline: size(inline),
          block: size(block),
        });
        const overrides = document.documentElement.style;
        const property = '--ui-message-font-size';
        const original = overrides.getPropertyValue(property);
        const priority = overrides.getPropertyPriority(property);
        const before = readSizes();
        try {
          overrides.setProperty(property, `${before.body + 4}px`);
          await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
          return { before, after: readSizes() };
        } finally {
          if (original) overrides.setProperty(property, original, priority);
          else overrides.removeProperty(property);
        }
      });
      assert.ok(sizes.after.body > sizes.before.body, '消息排版设置放大正文');
      assert.ok(sizes.after.inline > sizes.before.inline, '行内公式跟随正文放大字号');
      assert.ok(sizes.after.block > sizes.before.block, '块公式跟随正文放大字号');
    });

    await t.test('重启后按原始公式回放且不重复请求模型', async () => {
      const sessionId = await page.evaluate(
        async () => (await window.limea.listSessions()).items[0]!.sessionId,
      );
      const saved = await page.evaluate(
        async (sessionId) =>
          (await window.limea.listMessages({ sessionId })).items.find(
            (message) => message.role === 'assistant',
          )!,
        sessionId,
      );
      assert.equal(saved.content, content);
      assert.equal(saved.status, 'complete');
      const annotations = await markdown().locator('.katex annotation').allTextContents();
      await application!.close();
      page = await launch();
      await page.locator('.sidebar-session').filter({ hasText: '验证数学公式' }).click();
      await markdown().getByText('后续正文仍然可读。', { exact: true }).waitFor();
      assert.equal(await markdown().locator('[data-sd-animate]').count(), 0);
      assert.deepEqual(
        await markdown().locator('.katex annotation').allTextContents(),
        annotations,
      );
      assert.equal(await markdown().locator('.katex-error').count(), 1);
      await assertImageLoaded();
      const replay = await page.evaluate(
        async (sessionId) =>
          (await window.limea.listMessages({ sessionId })).items.find(
            (message) => message.role === 'assistant',
          )!,
        sessionId,
      );
      assert.deepEqual(replay, saved);
      assert.equal(requestCount, 1);
    });
    assert.deepEqual(errors, []);
  } catch (error) {
    await mkdir(resolve('artifacts'), { recursive: true });
    await writeFile(resolve('artifacts/markdown-math-process.log'), processOutput.join(''));
    throw error;
  } finally {
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
    await application?.close();
    assert.equal(resolve(dirname(profile)), resolve(tmpdir()));
    assert.ok(basename(profile).startsWith('limea-markdown-math-'));
    await rm(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
  }
});
