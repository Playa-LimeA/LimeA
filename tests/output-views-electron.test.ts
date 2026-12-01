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
import { outputFence, outputViews } from './fixtures/output-views.ts';

declare const window: Window & { limea: DesktopApi };

async function ready(page: Page) {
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

test('正文展示组件流式、降级、复制、窄栏和重启回放', { timeout: 120_000 }, async (t) => {
  const profile = await mkdtemp(join(tmpdir(), 'limea-output-views-'));
  await mkdir(resolve('artifacts'), { recursive: true });
  let responseReady = Promise.withResolvers<ServerResponse>();
  let requests = 0;
  const server = createServer(async (request, response) => {
    await Array.fromAsync(request);
    requests++;
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.flushHeaders();
    responseReady.resolve(response);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const image = await readFile(resolve('tests/fixtures/test-image.png'));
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
  const processOutput: string[] = [];
  const launch = async () => {
    app = await electron.launch({
      executablePath: createRequire(import.meta.url)('electron') as string,
      args: [resolve(process.env['LIMEA_TEST_APP_DIR'] ?? '.')],
      env,
    });
    app.process().stdout?.on('data', (chunk: Buffer) => processOutput.push(chunk.toString()));
    app.process().stderr?.on('data', (chunk: Buffer) => processOutput.push(chunk.toString()));
    const next = await app.firstWindow();
    next.setDefaultTimeout(10_000);
    next.on('pageerror', (error) => errors.push(error.message));
    await next.route('https://images.limea.test/**', (route) =>
      route.fulfill(
        route.request().url().endsWith('missing.png')
          ? { status: 404, body: '' }
          : { contentType: 'image/png', body: image },
      ),
    );
    await ready(next);
    return next;
  };
  try {
    page = await launch();
    await page.evaluate(
      async (baseURL) => {
        const channel = (await window.limea.listModelServices())
          .flatMap((vendor) => vendor.channels)
          .find((entry) => entry.providerId === 'deepseek')!;
        await window.limea.saveModelSettings({
          name: '展示回归',
          providerId: 'deepseek',
          protocol: 'chat-completions',
          defaultOfferingId: channel.defaultOfferingId,
          models: [{ offeringId: channel.defaultOfferingId, settings: { maxOutputTokens: 8192 } }],
          apiKey: 'local-output-view-test-only',
          baseURL,
        });
      },
      `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    );
    await page.reload();
    await ready(page);
    await page.waitForFunction(
      () =>
        document.querySelector<HTMLTextAreaElement>('.cy-composer textarea')?.disabled === false,
    );
    await page.locator('.cy-composer textarea').fill('验证展示组件');
    await page.locator('.cy-composer textarea').press('Enter');
    const response = await responseReady.promise;
    let content = '';
    const append = (chunk: string) => {
      content += chunk;
      response.write(protocolStream('chat-completions', { chunks: [chunk], finish: false }));
    };
    const views = () => page!.locator('[data-role="assistant"] [data-output-view]');
    const imageView = () =>
      views().filter({
        has: page!.getByRole('heading', { name: outputViews[0].title, exact: true }),
      });

    await t.test('JSON 完整但围栏未完成时不提前展示，闭合后不等整轮结束', async () => {
      append('这几个小游戏都适合一起玩。\n\n' + outputFence(outputViews[0]).slice(0, -3));
      await page!.getByRole('status').filter({ hasText: '正在整理' }).waitFor();
      assert.equal(await views().count(), 0);
      append('``');
      assert.equal(await views().count(), 0);
      append('`\n\n');
      await imageView().waitFor();
      assert.equal(await page!.getByRole('button', { name: '停止', exact: true }).count(), 1);
    });
    await t.test('三种组件与正文混排，图片失败不影响其他条目', async () => {
      append(
        '接下来可以按阶段尝试。\n\n' +
          outputFence(outputViews[1]) +
          '\n\n' +
          outputFence(outputViews[2]) +
          '\n\n完成安排后再根据实际情况调整。',
      );
      await page!.getByText('完成安排后再根据实际情况调整。', { exact: true }).waitFor();
      assert.deepEqual(
        await views().evaluateAll((nodes) =>
          nodes.map((node) => node.getAttribute('data-output-view')),
        ),
        ['image-list', 'timeline', 'distribution'],
      );
      await imageView().locator('img.chat-output-thumbnail').scrollIntoViewIfNeeded();
      await page!.waitForFunction(
        () =>
          (document.querySelector<HTMLImageElement>('.chat-output-thumbnail[src]')?.naturalWidth ??
            0) > 0,
      );
      await imageView().getByRole('img', { name: '失效图片', exact: true }).waitFor();
      assert.equal(
        await imageView().getByRole('link', { name: '插件仓库' }).getAttribute('href'),
        'https://github.com/Playa-LimeA/LimeA-Plugins',
      );
      assert.match(await page!.locator('.chat-output-total').innerText(), /240/);
      await imageView().screenshot({ path: resolve('artifacts/output-view-images.png') });
      await page!
        .locator('[data-output-view="timeline"]')
        .screenshot({ path: resolve('artifacts/output-view-timeline.png') });
      await page!
        .locator('[data-output-view="distribution"]')
        .screenshot({ path: resolve('artifacts/output-view-distribution.png') });
    });
    await t.test('窄聊天栏、主题变量与数据展开可用，不改变正在阅读的位置', async () => {
      const bar = page!.locator('.chat-output-bar > span').first();
      const beforeColor = await bar.evaluate((node) => getComputedStyle(node).backgroundColor);
      await page!.evaluate(() => {
        document.documentElement.style.setProperty('--primary', '#e4657a');
      });
      await page!.waitForFunction(
        (previous) =>
          getComputedStyle(document.querySelector('.chat-output-bar > span')!).backgroundColor !==
          previous,
        beforeColor,
      );
      await page!.locator('.chat-assistant-content').evaluateAll((nodes) =>
        nodes.forEach((node) => {
          (node as HTMLElement).style.width = '320px';
        }),
      );
      await imageView().scrollIntoViewIfNeeded();
      await page!.waitForFunction(
        () =>
          document.querySelector('.chat-output-thumbnail')!.getBoundingClientRect().width === 48,
      );
      assert.equal(
        await views().evaluateAll((nodes) =>
          nodes.some((node) => node.scrollWidth > node.clientWidth + 1),
        ),
        false,
      );
      await imageView().locator('summary').click();
      await imageView().locator('details[open] pre').waitFor();
      await imageView().locator('summary').press('Enter');
      assert.equal(await imageView().locator('details[open]').count(), 0);
      await imageView().screenshot({ path: resolve('artifacts/output-view-narrow.png') });
      const scrollTop = await page!.locator('.chat-scroll').evaluate((node) => node.scrollTop);
      append('\n\n这是一段继续到达的文字。');
      await page!
        .getByText('这是一段继续到达的文字。', { exact: true })
        .waitFor({ state: 'attached' });
      const afterScroll = await page!.locator('.chat-scroll').evaluate((node) => node.scrollTop);
      assert.ok(
        Math.abs(afterScroll - scrollTop) < 3,
        `reading position changed: ${scrollTop} -> ${afterScroll}`,
      );
      await page!.locator('.chat-assistant-content').evaluateAll((nodes) =>
        nodes.forEach((node) => {
          (node as HTMLElement).style.removeProperty('width');
        }),
      );
    });
    await t.test('未知类型与普通代码示例保留原文，复制消息保留可读数值', async () => {
      append(
        '\n\n' +
          outputFence({ v: 99, type: 'distribution', title: '未知版本' }) +
          '\n\n````markdown\n' +
          outputFence(outputViews[1]) +
          '\n````\n\n[独立引用来源][repo]\n\n[repo]: https://github.com/Playa-LimeA/LimeA-Plugins\n\n最终正文。',
      );
      response.end(protocolStream('chat-completions', { chunks: [] }));
      await page!.getByRole('button', { name: '停止', exact: true }).waitFor({ state: 'detached' });
      await page!
        .getByText('暂时无法展示这段内容，可查看原始数据。', { exact: true })
        .waitFor({ state: 'attached' });
      assert.equal(await views().count(), 3);
      assert.equal(
        await page!.getByRole('link', { name: '独立引用来源', exact: true }).getAttribute('href'),
        'https://github.com/Playa-LimeA/LimeA-Plugins',
      );
      await page!
        .locator('[data-role="assistant"]')
        .getByRole('button', { name: '复制消息', exact: true })
        .click();
      await page!
        .locator('[data-role="assistant"]')
        .getByRole('button', { name: '已复制', exact: true })
        .waitFor();
      const copied = await app!.evaluate(({ clipboard }) => clipboard.readText());
      assert.match(copied, /120 分钟/);
      assert.match(copied, /##|掌握基础/);
      assert.ok(copied.includes('```limea-view'), '演示代码与未知协议保留原文');
      assert.ok(!copied.includes('"value": 120'), '有效组件不复制为数据对象');
    });
    const sessionId = await page.evaluate(
      async () => (await window.limea.listSessions()).items[0]!.sessionId,
    );
    await t.test('持久正文保持原文，重启后重建组件且不重复请求模型', async () => {
      const saved = await page!.evaluate(
        async (id) =>
          (await window.limea.listMessages({ sessionId: id })).items.find(
            (message) => message.role === 'assistant',
          )!,
        sessionId,
      );
      assert.equal(saved.content, content);
      await app!.close();
      page = await launch();
      await page.locator('.sidebar-session').filter({ hasText: '验证展示组件' }).click();
      await page.getByText('最终正文。', { exact: true }).waitFor();
      assert.equal(await views().count(), 3);
      const replay = await page.evaluate(
        async (id) =>
          (await window.limea.listMessages({ sessionId: id })).items.find(
            (message) => message.role === 'assistant',
          )!,
        sessionId,
      );
      assert.deepEqual(replay, saved);
      assert.equal(requests, 1);
    });
    await t.test('停止未闭合展示后显示原文，重启仍不误认成完整组件', async () => {
      responseReady = Promise.withResolvers<ServerResponse>();
      await page!
        .locator('.cy-composer textarea')
        .fill('取消测试\n\n' + outputFence(outputViews[0]));
      await page!.locator('.cy-composer textarea').press('Enter');
      const next = await responseReady.promise;
      next.write(
        protocolStream('chat-completions', {
          chunks: [outputFence(outputViews[2]).slice(0, -3)],
          finish: false,
        }),
      );
      await page!.getByRole('status').filter({ hasText: '正在整理' }).waitFor();
      assert.equal(await page!.locator('[data-role="user"] [data-output-view]').count(), 0);
      await page!.getByRole('button', { name: '停止', exact: true }).click();
      await page!.getByText('内容未完成，已保留原始数据。', { exact: true }).waitFor();
      next.end();
      assert.equal(await page!.locator('.chat-output-pending').count(), 0);
      await app!.close();
      page = await launch();
      await page.locator('.sidebar-session').filter({ hasText: '验证展示组件' }).click();
      await page.getByText('内容未完成，已保留原始数据。', { exact: true }).waitFor();
      assert.equal(await page.locator('.chat-output-pending').count(), 0);
      assert.equal(requests, 2);
    });
    assert.deepEqual(errors, []);
  } catch (error) {
    await page?.screenshot({ path: resolve('artifacts/output-views-failure.png') }).catch(() => {});
    await writeFile(resolve('artifacts/output-views-process.log'), processOutput.join(''));
    throw error;
  } finally {
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
    await app?.close();
    assert.equal(resolve(dirname(profile)), resolve(tmpdir()));
    assert.ok(basename(profile).startsWith('limea-output-views-'));
    await rm(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
  }
});
