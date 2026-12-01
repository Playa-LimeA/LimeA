import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import test from 'node:test';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright';
import { annotationInsertText } from '../src/shared/annotation-list.ts';
import type { DesktopApi } from '../src/shared/contracts/app.ts';
import { protocolStream } from './fixtures/model-protocol-stream.ts';

declare const window: Window & { limea: DesktopApi };

test(
  '标注标题双语展示与键盘浮层，复制、请求、历史和知识库位置保持原文',
  { timeout: 120_000 },
  async (t) => {
    const profile = await mkdtemp(join(tmpdir(), 'limea-annotation-label-'));
    await mkdir(resolve('artifacts'), { recursive: true });
    const requests: { messages: { role: string; content: unknown }[] }[] = [];
    const server = createServer(async (request, response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      requests.push(JSON.parse(Buffer.concat(chunks).toString()));
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.end(protocolStream('chat-completions', { chunks: ['已收到标注'] }));
    });
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      LIMEA_USER_DATA_DIR: profile,
      LIMEA_SKIP_FIRST_LAUNCH: '1',
      LIMEA_DISABLE_SANDBOX_SETUP: '1',
    };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.ELECTRON_RENDERER_URL;
    let app: ElectronApplication | undefined;
    let page: Page | undefined;
    const errors: string[] = [];
    const text = (language: 'zh-CN' | 'en-US') =>
      annotationInsertText(
        {
          version: 1,
          target: { messageId: 'image-message', source: 'image.png' },
          image: { width: 1000, height: 700 },
          nextIndex: 4,
          items: [1, 3].map((index) => ({
            id: `item-${index}`,
            index,
            kind: 'rect',
            box: { x: 0.12, y: 0.154, width: 0.304, height: 0.188 },
            note: `测试 ${index}`,
            createdAt: 0,
          })),
        },
        language,
        language === 'zh-CN' ? { reason: 'version-changed' } : { relativePath: 'output/预览.png' },
      );
    const content = `请查看这些位置：\n${text('zh-CN')}\n\n${text('en-US')}\n请保留其他文字。`;
    try {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      app = await electron.launch({
        executablePath: createRequire(import.meta.url)('electron') as string,
        args: [resolve(process.env['LIMEA_TEST_APP_DIR'] ?? '.')],
        env,
      });
      page = await app.firstWindow();
      page.setDefaultTimeout(15_000);
      page.on('pageerror', (error) => errors.push(error.message));
      const ready = async () => {
        await page!.waitForFunction(
          async () => (await window.limea.getStartupState()).phase === 'shell-ready',
        );
        await page!.locator('.workspace-root:visible .chat-composer-model-trigger').waitFor();
        for (let attempt = 0; ; attempt++) {
          try {
            await page!.evaluate(() => window.limea.listModelServices());
            break;
          } catch (error) {
            if (attempt >= 100) throw error;
            await page!.waitForTimeout(100);
          }
        }
      };
      await ready();
      await page.evaluate(
        async (baseURL) => {
          const channel = (await window.limea.listModelServices())
            .flatMap((item) => item.channels)
            .find((item) => item.providerId === 'deepseek')!;
          await window.limea.saveModelSettings({
            name: '标注标题测试',
            providerId: channel.providerId,
            protocol: 'chat-completions',
            defaultOfferingId: channel.defaultOfferingId,
            models: [{ offeringId: channel.defaultOfferingId, settings: {} }],
            apiKey: 'test-only',
            baseURL,
            makeActive: true,
          });
          localStorage.setItem('limea.language', 'zh-CN');
        },
        `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
      );
      await page.reload();
      await ready();
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0]!.setSize(1280, 900),
      );
      const composer = page.locator('.workspace-root:visible .cy-composer');
      await composer.locator('textarea').fill('普通草稿');
      await app.evaluate(({ clipboard }, raw) => clipboard.writeText(raw), content);
      await composer.locator('textarea').press('Control+A');
      await composer.locator('textarea').press('Control+V');
      const editor = composer.locator('.ant-sender-input-slot');
      const draftLabels = editor.locator('.annotation-message-label');
      await draftLabels.nth(3).waitFor();
      await editor.press('Control+Z');
      await composer.locator('textarea').waitFor();
      assert.equal(
        await composer.locator('textarea').inputValue(),
        '普通草稿',
        '首次粘贴标注可撤回原普通草稿',
      );
      await composer.locator('textarea').press('Control+Y');
      await draftLabels.nth(3).waitFor();
      const rawDraft = async () => {
        const input = composer.getByRole('textbox');
        await input.focus();
        await input.press('Control+A');
        await input.press('Control+C');
        return (await app!.evaluate(({ clipboard }) => clipboard.readText())).replaceAll(
          '\r\n',
          '\n',
        );
      };
      const resetDraft = async () => {
        if (await composer.locator('textarea').count()) {
          await composer.locator('textarea').fill(content);
        } else {
          await app!.evaluate(({ clipboard }, raw) => clipboard.writeText(raw), content);
          await editor.focus();
          await editor.press('Control+A');
          await editor.press('Control+V');
        }
        await draftLabels.nth(3).waitFor();
      };
      const selectTextAndFirstBlock = async () => {
        await editor.focus();
        await editor.evaluate((node) => {
          const block = node.querySelector('[data-slot-key^="image-annotation-"]')!;
          const range = document.createRange();
          range.setStart(node, 0);
          range.setEndAfter(block);
          getSelection()!.removeAllRanges();
          getSelection()!.addRange(range);
        });
      };
      const expectLabels = (count: number) =>
        page!.waitForFunction(
          (expected) =>
            document
              .querySelector('.workspace-root[data-conversation-mode="work"] .cy-composer')
              ?.querySelectorAll('.annotation-message-label').length === expected,
          count,
        );
      const remainder = content.slice(content.indexOf(text('zh-CN')) + text('zh-CN').length);
      await t.test('普通文字与标注块剪切后撤销，同时恢复隐藏原文', async () => {
        await selectTextAndFirstBlock();
        await editor.press('Control+X');
        assert.equal(await draftLabels.count(), 2);
        await composer.getByRole('textbox').press('Control+Z');
        await draftLabels.nth(3).waitFor();
        assert.equal(await draftLabels.count(), 4, '撤销恢复两个区域标签');
        assert.equal(await rawDraft(), content, '撤销恢复原图路径、坐标、备注与普通文字');
        await editor.press('Control+Shift+Z');
        await expectLabels(2);
        assert.equal(await rawDraft(), remainder, '重做剪切保留其余原文');
        await editor.evaluate((node) =>
          node.dispatchEvent(
            new InputEvent('beforeinput', {
              bubbles: true,
              cancelable: true,
              inputType: 'historyUndo',
            }),
          ),
        );
        await expectLabels(4);
        assert.equal(await rawDraft(), content, '原生撤销事件使用同一份草稿历史');
      });
      await resetDraft();
      await t.test('普通文字与标注块粘贴替换后撤销，同时恢复隐藏原文', async () => {
        await selectTextAndFirstBlock();
        await app!.evaluate(({ clipboard }) => clipboard.writeText('替换文字'));
        await editor.press('Control+V');
        assert.equal(await draftLabels.count(), 2);
        await editor.press('Control+End');
        await page!.keyboard.type('abc');
        await editor.press('Control+Z');
        await expectLabels(2);
        assert.equal(await rawDraft(), `替换文字${remainder}`, '先撤销替换后的普通输入');
        await composer.getByRole('textbox').press('Control+Z');
        await draftLabels.nth(3).waitFor();
        assert.equal(await draftLabels.count(), 4, '撤销恢复被替换的区域标签');
        assert.equal(await rawDraft(), content, '替换撤销保留完整模型输入');
        await editor.press('Control+Y');
        await expectLabels(2);
        assert.equal(await rawDraft(), `替换文字${remainder}`);
        await editor.press('Control+Y');
        assert.equal(await rawDraft(), `替换文字${remainder}abc`);
        await editor.press('Control+Z');
        await editor.press('Control+Z');
        await expectLabels(4);
      });
      await resetDraft();
      await t.test('整份草稿剪切删空后跨输入模式撤销与重做', async () => {
        await editor.focus();
        await editor.press('Control+A');
        await editor.press('Control+X');
        await composer.locator('textarea').waitFor();
        assert.equal(await composer.locator('textarea').inputValue(), '');
        await composer.locator('textarea').press('Control+Z');
        await expectLabels(4);
        assert.equal(await rawDraft(), content);
        await editor.press('Control+Y');
        await composer.locator('textarea').waitFor();
        assert.equal(await composer.locator('textarea').inputValue(), '');
        await composer.locator('textarea').press('Control+Z');
        await expectLabels(4);
      });
      await resetDraft();
      assert.doesNotMatch(
        (await editor.textContent())!,
        /\[x |备注：|note:|Image:|原图：|ReadImage/,
      );
      assert.match((await editor.textContent())!, /图片标注：区域1 测试 1/);
      await composer.screenshot({ path: resolve('artifacts/annotation-composer-zh.png') });
      await draftLabels.first().focus();
      await page.keyboard.press('Enter');
      await page.locator('.annotation-message-popover').waitFor();
      assert.equal(requests.length, 0, '标签按钮回车只展开说明，不发送');
      await page.keyboard.press('Escape');
      await page.locator('.annotation-message-popover').waitFor({ state: 'detached' });
      await draftLabels.first().and(page.locator(':focus')).waitFor();

      await editor.focus();
      await editor.press('Control+Home');
      await page.keyboard.insertText('临时');
      await editor.press('Control+Home');
      await editor.press('Shift+ArrowRight');
      await editor.press('Shift+ArrowRight');
      assert.equal(await editor.evaluate(() => getSelection()?.toString()), '临时');
      await editor.press('Backspace');
      await editor.press('Control+End');
      await editor.press('Shift+Enter');
      await editor.press('Backspace');
      await editor.press('Control+A');
      await editor.press('Control+C');
      assert.equal(
        (await app.evaluate(({ clipboard }) => clipboard.readText())).replaceAll('\r\n', '\n'),
        content,
        '复制输入框仍包含所有隐藏坐标，普通输入和换行未改变标注原文',
      );
      await editor.press('Control+X');
      await composer.locator('textarea').waitFor();
      assert.equal(await composer.locator('textarea').inputValue(), '');
      await composer.locator('textarea').press('Control+V');
      await draftLabels.nth(3).waitFor();
      // 选区从不可编辑备注内部开始，替换时必须连同隐藏原文整块移除。
      await editor.evaluate((node) => {
        const block = node.querySelector('[data-slot-key^="image-annotation-"]')!;
        const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
        let note: Node | null;
        while ((note = walker.nextNode())) {
          if (!note.textContent?.includes('测试 1')) continue;
          const range = document.createRange();
          range.setStart(note, 2);
          range.setEndAfter(block);
          getSelection()!.removeAllRanges();
          getSelection()!.addRange(range);
          break;
        }
      });
      await app.evaluate(({ clipboard }) => clipboard.writeText('临时替换'));
      await editor.press('Control+V');
      assert.equal(await draftLabels.count(), 2);
      await editor.press('Control+A');
      await editor.press('Control+C');
      assert.equal(
        (await app.evaluate(({ clipboard }) => clipboard.readText())).replaceAll('\r\n', '\n'),
        content.replace(text('zh-CN'), '临时替换'),
      );
      await app.evaluate(({ clipboard }, raw) => clipboard.writeText(raw), content);
      await editor.press('Control+V');
      await draftLabels.nth(3).waitFor();
      // 已有标注槽时再粘贴清单，仍按完整草稿识别并转换为紧凑块。
      await app.evaluate(({ clipboard }, raw) => clipboard.writeText(`\n${raw}`), text('zh-CN'));
      await editor.focus();
      await editor.press('Control+End');
      await editor.press('Control+V');
      await draftLabels.nth(5).waitFor();
      await editor.press('Control+Z');
      await expectLabels(4);
      assert.equal(await rawDraft(), content, '新清单重建插槽后仍可撤销粘贴');
      await editor.press('Control+Shift+Z');
      await expectLabels(6);
      assert.equal(await rawDraft(), `${content}\n${text('zh-CN')}`);
      await editor.press('Control+End');
      await editor.press('Backspace');
      assert.equal(await draftLabels.count(), 4, '退格删除刚粘贴的完整标注块');
      await editor.press('Control+A');
      await editor.press('Control+C');
      const afterRemove = (await app.evaluate(({ clipboard }) => clipboard.readText())).replaceAll(
        '\r\n',
        '\n',
      );
      assert.ok(afterRemove === content || afterRemove === `${content}\n`);
      if (afterRemove.endsWith('\n')) {
        await editor.press('Control+End');
        await editor.press('Backspace');
      }
      await editor.press('Control+A');
      await editor.press('Control+C');
      assert.equal(
        (await app.evaluate(({ clipboard }) => clipboard.readText())).replaceAll('\r\n', '\n'),
        content,
      );
      // 组字中的回车不发送；实际平台输入法仍沿用组件库的组合事件判断。
      await editor.evaluate((node) => {
        node.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
        node.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, isComposing: true }),
        );
        node.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
      });
      assert.equal(requests.length, 0);
      await composer.getByRole('button', { name: '发送', exact: true }).click();
      const message = page
        .locator('.workspace-root:visible .chat-message-row[data-role="user"]')
        .first();
      const labels = message.locator('.annotation-message-label');
      await labels.nth(3).waitFor();
      await page
        .locator('.chat-message-row[data-role="assistant"]')
        .getByText('已收到标注', { exact: true })
        .waitFor();
      assert.deepEqual(await labels.allTextContents(), [
        '图片标注：区域1',
        '图片标注：区域3',
        '图片标注：区域1',
        '图片标注：区域3',
      ]);
      const bubble = message.locator(
        '[data-slot="bubble"][data-align="end"][data-variant="default"] > [data-slot="bubble-content"]',
      );
      const assertAccentBubble = async () => {
        const palette = await bubble.evaluate((element) => {
          const theme = getComputedStyle(document.documentElement);
          const expected = document.createElement('span').style;
          expected.backgroundColor = theme.getPropertyValue('--primary').trim();
          expected.color = theme.getPropertyValue('--primary-foreground').trim();
          const style = getComputedStyle(element);
          const label = element.querySelector('.annotation-message-label')!;
          return {
            background: style.backgroundColor,
            foreground: style.color,
            label: getComputedStyle(label).color,
            primary: expected.backgroundColor,
            primaryForeground: expected.color,
          };
        });
        assert.equal(palette.background, palette.primary);
        assert.equal(palette.foreground, palette.primaryForeground);
        assert.equal(palette.label, palette.primaryForeground);
      };
      await assertAccentBubble();
      assert.equal(
        await bubble.textContent(),
        [
          '请查看这些位置：',
          '图片标注：区域1 测试 1',
          '图片标注：区域3 测试 3',
          '',
          '图片标注：区域1 测试 1',
          '图片标注：区域3 测试 3',
          '请保留其他文字。',
        ].join('\n'),
      );
      assert.doesNotMatch(
        (await bubble.textContent())!,
        /\[x |y 15\.4%|备注：|note:|Image:|原图：|ReadImage/,
      );
      assert.equal(await labels.first().locator('svg').count(), 1);
      await message.screenshot({ path: resolve('artifacts/annotation-label-message-zh.png') });
      await labels.first().focus();
      await page.keyboard.press('Enter');
      const popover = page.locator('.annotation-message-popover');
      await popover.waitFor();
      assert.match((await popover.textContent())!, /共 2 处.*百分比.*只插入标注清单/s);
      await page.screenshot({ path: resolve('artifacts/annotation-label-dark-zh.png') });
      await page.keyboard.press('Escape');
      // Radix 在关闭后的异步清理中恢复焦点；等待真实恢复，不把键盘回包当作完成。
      await page.waitForFunction(
        (node) => node === document.activeElement,
        await labels.first().elementHandle(),
        { timeout: 5_000 },
      );
      await message.getByRole('button', { name: '复制消息', exact: true }).click();
      // 已复制只在异步 writeText 完成后出现；再严格核对系统剪贴板的完整原文。
      await message
        .getByRole('button', { name: '已复制', exact: true })
        .waitFor({ timeout: 5_000 });
      assert.equal(
        (await app.evaluate(({ clipboard }) => clipboard.readText())).replaceAll('\r\n', '\n'),
        content,
      );
      assert.equal(requests.length, 1);
      assert.equal(
        requests[0]!.messages.filter((entry) => entry.role === 'user' && entry.content === content)
          .length,
        1,
      );
      const sessionId = await page.evaluate(
        async () =>
          (await window.limea.listSessions({ conversationMode: 'work', limit: 10 })).items[0]!
            .sessionId,
      );
      await page.reload();
      await ready();
      await page.locator(`[data-session-id="${sessionId}"]`).first().click();
      await labels.nth(3).waitFor();
      const persisted = await page.evaluate(
        async (sessionId) =>
          (await window.limea.listMessages({ sessionId, limit: 10 })).items.find(
            (row) => row.role === 'user',
          )!.content,
        sessionId,
      );
      assert.equal(persisted, content);
      assert.equal(requests.length, 1, '刷新只重新渲染，不重发模型请求');

      await page.locator('.sidebar-settings:visible').click();
      await page
        .locator('.settings-navigation:visible')
        .getByRole('button', { name: '外观', exact: true })
        .click();
      await page.getByRole('combobox', { name: '明暗主题' }).click();
      await page.getByRole('option', { name: '浅色', exact: true }).click();
      await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
      await page.getByRole('radio', { name: '冷紫蓝', exact: true }).click();
      await page.waitForFunction(
        () => document.documentElement.style.getPropertyValue('--primary') === '#4c65ca',
      );
      await page.locator('.settings-back:visible').click();
      await page.locator('button.sidebar-profile:visible').click();
      const language = page.getByRole('menuitem', { name: /^界面语言/ });
      await language.focus();
      await language.press('ArrowRight');
      await page.getByRole('menuitemradio', { name: 'English', exact: true }).press('Enter');
      await page.waitForFunction(() => document.documentElement.lang === 'en-US');
      assert.deepEqual(await labels.allTextContents(), [
        'Image annotation: Region 1',
        'Image annotation: Region 3',
        'Image annotation: Region 1',
        'Image annotation: Region 3',
      ]);
      await assertAccentBubble();
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0]!.setSize(900, 820),
      );
      await labels.first().click();
      await popover.waitFor();
      assert.match(
        (await popover.textContent())!,
        /2 marked.*percentages.*Only the annotation list/s,
      );
      assert.equal(await bubble.evaluate((node) => node.scrollWidth <= node.clientWidth + 1), true);
      assert.equal(
        await popover.evaluate((node) => {
          const rect = node.getBoundingClientRect();
          return rect.left >= 0 && rect.right <= innerWidth;
        }),
        true,
      );
      await page.screenshot({ path: resolve('artifacts/annotation-label-light-en.png') });
      await page.keyboard.press('Escape');

      // 全文识别不能因知识库标签插在围栏中而把代码示例变为标题。
      const base = await page.evaluate(
        async () =>
          (await window.limea.knowledgeRequest({ action: 'createBase', name: '测试资料' })).base!,
      );
      const chinese = text('zh-CN');
      const entryStart = chinese.indexOf('#1 ');
      const entryEnd = chinese.indexOf('\n', entryStart);
      for (const [body, offset, expected] of [
        [`\`\`\`text\n${chinese}\n\`\`\`\n${text('en-US')}`, 8, 2],
        [chinese, 5, 0],
        [chinese, chinese.indexOf('\n'), 0],
        [chinese, entryStart + 3, 0],
        [chinese, entryStart, 2],
        [chinese, entryEnd, 2],
      ] as const) {
        const result = await page.evaluate(
          async ({ sessionId, base, body, offset }) =>
            window.limea.startRun({
              sessionId,
              requestKey: crypto.randomUUID(),
              content: body,
              inputContext: {
                type: 'knowledge',
                version: 1,
                action: 'ask',
                baseId: base.baseId,
                baseName: base.name,
                textOffset: offset,
              },
            }),
          { sessionId, base, body, offset },
        );
        // 后台准备混排历史后重载快照，不依赖输入框发送时才会补入的界面状态。
        await page.waitForFunction(
          async ({ sessionId, messageId }) =>
            (await window.limea.listMessages({ sessionId, limit: 10 })).items.some(
              (item) => item.messageId === messageId && item.status === 'complete',
            ),
          { sessionId, messageId: result.outputMessage.messageId },
        );
        await page.reload();
        await ready();
        await page.locator(`[data-session-id="${sessionId}"]`).first().click();
        const row = page.locator(
          `.chat-message-row[data-message-id="${result.inputMessage.messageId}"]`,
        );
        await row.locator('.knowledge-input-context').waitFor();
        assert.equal(await row.locator('.annotation-message-label').count(), expected);
        const knowledgeTitle = await row.locator('.knowledge-input-label').textContent();
        if (body === chinese) {
          const displayed = expected
            ? [
                `${offset === entryStart ? knowledgeTitle : ''}Image annotation: Region 1 测试 1${offset === entryEnd ? knowledgeTitle : ''}`,
                'Image annotation: Region 3 测试 3',
              ].join('\n')
            : `${body.slice(0, offset)}${knowledgeTitle}${body.slice(offset)}`;
          assert.equal(await row.locator('.chat-message-bubble').textContent(), displayed);
        }
      }
      // 知识库已经在槽模式中时粘贴标注，位置按隐藏原文而非标签字数累计。
      await page.locator('.sidebar-settings:visible').click();
      await page
        .locator('.settings-navigation:visible')
        .getByRole('button', { name: 'Knowledge base', exact: true })
        .click();
      const settings = page.locator('.knowledge-settings-page');
      await settings.getByRole('button', { name: 'Open 测试资料', exact: true }).click();
      await settings.getByRole('button', { name: 'Ask about this base', exact: true }).click();
      await editor.locator('.knowledge-input-label').waitFor();
      await app.evaluate(({ clipboard }, raw) => clipboard.writeText(`${raw}\n`), chinese);
      await editor.focus();
      await editor.press('Control+Home');
      await editor.press('Control+V');
      await draftLabels.nth(1).waitFor();
      assert.deepEqual(await draftLabels.allTextContents(), [
        'Image annotation: Region 1',
        'Image annotation: Region 3',
      ]);
      assert.equal(await editor.locator('.knowledge-input-label').count(), 1);
      await composer.screenshot({ path: resolve('artifacts/annotation-composer-en.png') });
      await editor.press('Control+A');
      await editor.press('Control+C');
      const mixedContent = (await app.evaluate(({ clipboard }) => clipboard.readText())).replaceAll(
        '\r\n',
        '\n',
      );
      assert.equal(mixedContent, `${chinese}\nUse this knowledge base to answer:`);
      await editor.press('Control+X');
      await composer.locator('textarea').waitFor();
      await composer.locator('textarea').press('Control+Z');
      await expectLabels(2);
      await editor.locator('.knowledge-input-label').waitFor();
      assert.equal(await rawDraft(), mixedContent, '撤销同时恢复知识库标签及原文位置');
      await page.locator('button.sidebar-profile:visible').click();
      const languageEntry = page.getByRole('menuitem', { name: /^Interface language/ });
      await languageEntry.focus();
      await languageEntry.press('ArrowRight');
      await page
        .getByRole('menuitemradio', { name: 'Simplified Chinese', exact: true })
        .press('Enter');
      await page.waitForFunction(() => document.documentElement.lang === 'zh-CN');
      assert.deepEqual(await draftLabels.allTextContents(), ['图片标注：区域1', '图片标注：区域3']);
      const requestCount = requests.length;
      await page.evaluate(
        (baseId) => window.limea.knowledgeRequest({ action: 'updateBase', baseId, enabled: false }),
        base.baseId,
      );
      await composer.getByRole('button', { name: '发送', exact: true }).click();
      await page
        .getByText('知识库已停用或不存在。请选择其他知识库，输入内容已保留。', { exact: true })
        .waitFor();
      assert.equal(await draftLabels.count(), 2, '受理失败保留紧凑草稿与完整原文');
      assert.equal(requests.length, requestCount);
      await page.evaluate(
        (baseId) => window.limea.knowledgeRequest({ action: 'updateBase', baseId, enabled: true }),
        base.baseId,
      );
      await composer.getByRole('button', { name: '发送', exact: true }).click();
      await composer.locator('textarea').waitFor();
      const mixed = await page.evaluate(async (baseId) => {
        const sessions = await window.limea.listSessions({ conversationMode: 'work', limit: 10 });
        for (const session of sessions.items) {
          const messages = await window.limea.listMessages({
            sessionId: session.sessionId,
            limit: 20,
          });
          const row = messages.items.find(
            (message) =>
              message.inputContext?.baseId === baseId &&
              message.content.endsWith('Use this knowledge base to answer:'),
          );
          if (row) return row;
        }
        return null;
      }, base.baseId);
      assert.equal(mixed?.content, mixedContent);
      assert.equal(mixed?.inputContext?.textOffset, chinese.length + 1);
      await composer.locator('textarea').press('Control+Z');
      assert.equal(
        await composer.locator('textarea').inputValue(),
        '',
        '成功发送后不撤回上一轮输入',
      );
      await page
        .getByRole('button', { name: /新建会话/ })
        .first()
        .click();
      await composer.locator('textarea').waitFor();
      await composer.locator('textarea').press('Control+Z');
      assert.equal(await composer.locator('textarea').inputValue(), '', '新草稿不继承上一会话历史');
      assert.equal(await draftLabels.count(), 0);
      assert.deepEqual(errors, []);
    } catch (error) {
      await page
        ?.screenshot({ path: resolve('artifacts/annotation-label-failure.png') })
        .catch(() => {});
      throw error;
    } finally {
      await app?.close();
      server.closeAllConnections();
      await new Promise<void>((done) => server.close(() => done()));
      const boundary = relative(tmpdir(), profile);
      assert.ok(boundary && !boundary.startsWith('..') && !isAbsolute(boundary));
      await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  },
);
