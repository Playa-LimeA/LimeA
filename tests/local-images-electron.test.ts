import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type ServerResponse } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import test from 'node:test';
import sharp from 'sharp';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright';
import type { DesktopApi } from '../src/shared/contracts/app.ts';
import { protocolStream } from './fixtures/model-protocol-stream.ts';
declare const window: Window & { limea: DesktopApi };

async function ready(page: Page) {
  await page.evaluate(async () => {
    const ready = Promise.withResolvers<void>();
    const accept = (state: { phase: string }) => {
      if (state.phase === 'shell-ready') ready.resolve();
      else if (['failed', 'quitting'].includes(state.phase)) ready.reject(new Error('宿主未就绪'));
    };
    const unsubscribe = window.limea.onStartupStateChanged(accept);
    const timer = setTimeout(() => ready.reject(new Error('宿主就绪超时')), 15000);
    try {
      accept(await window.limea.getStartupState());
      await ready.promise;
    } finally {
      unsubscribe();
      clearTimeout(timer);
    }
  });
  await page.locator('.chat-composer-model-trigger').waitFor();
}

test('本地图片流式展示、右栏缩放、文件树当前版本与历史快照', { timeout: 120000 }, async (t) => {
  const profile = await mkdtemp(join(tmpdir(), 'limea-local-image-ui-'));
  await mkdir(resolve('artifacts'), { recursive: true });
  const responseReady = Promise.withResolvers<ServerResponse>();
  const server = createServer(async (request, response) => {
    await Array.fromAsync(request);
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.flushHeaders();
    responseReady.resolve(response);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    LIMEA_USER_DATA_DIR: profile,
    LIMEA_DISABLE_SANDBOX_SETUP: '1',
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_RENDERER_URL;
  let app: ElectronApplication | undefined, page: Page | undefined;
  const errors: string[] = [];
  const launch = async () => {
    app = await electron.launch({
      executablePath: createRequire(import.meta.url)('electron') as string,
      args: [resolve(process.env['LIMEA_TEST_APP_DIR'] ?? '.')],
      env,
    });
    const next = await app.firstWindow();
    next.setDefaultTimeout(15000);
    next.on('pageerror', (error) => errors.push(error.message));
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
          name: '图片回归',
          providerId: 'deepseek',
          protocol: 'chat-completions',
          defaultOfferingId: channel.defaultOfferingId,
          models: [{ offeringId: channel.defaultOfferingId, settings: {} }],
          apiKey: 'local-image-test-only',
          baseURL,
        });
      },
      `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    );
    const path = join(profile, 'storage', 'conversation-files', '预览 image.png');
    const first = await sharp({
      create: { width: 1000, height: 700, channels: 4, background: '#91bc70' },
    })
      .png()
      .toBuffer();
    await writeFile(path, first);
    await page.reload();
    await ready(page);
    await page.waitForFunction(
      () =>
        document.querySelector<HTMLTextAreaElement>('.cy-composer textarea')?.disabled === false,
    );
    await page.locator('.cy-composer textarea').fill('验证本地图片');
    await page.locator('.cy-composer textarea').press('Enter');
    const response = await responseReady.promise;
    response.write(
      protocolStream('chat-completions', {
        chunks: ['这里是页面预览。\n\n![消息图片](<预览 image.png>)\n\n'],
        finish: false,
      }),
    );
    await t.test('模型尚未结束时图片可见并能打开右栏', async () => {
      await page!.locator('.chat-local-image:not([disabled])').waitFor();
      assert.equal(await page!.getByRole('button', { name: '停止', exact: true }).count(), 1);
      response.end(protocolStream('chat-completions', { finish: true }));
      await page!.getByRole('button', { name: '停止', exact: true }).waitFor({ state: 'hidden' });
      await page!.locator('.chat-local-image').click();
      await page!.locator('.image-viewer-stage img').waitFor();
      assert.equal(
        await page!
          .locator('.image-viewer-stage img')
          .evaluate((node) => (node as HTMLImageElement).naturalWidth),
        1000,
      );
      await page!.getByRole('button', { name: '放大', exact: true }).click();
      await page!.getByRole('button', { name: '适应窗口', exact: true }).click();
      await page!.getByRole('button', { name: '100% 尺寸', exact: true }).click();
      await page!.locator('.image-viewer-viewport').focus();
      await page!.keyboard.press('+');
      assert.match(await page!.locator('.image-viewer-controls').innerText(), /125%/);
      const box = (await page!.locator('.image-viewer-viewport').boundingBox())!;
      await page!.mouse.move(box.x + 180, box.y + 150);
      await page!.mouse.down();
      await page!.mouse.move(box.x + 60, box.y + 60, { steps: 6 });
      await page!.mouse.up();
      assert.ok(
        await page!.locator('.image-viewer-viewport').evaluate((node) => node.scrollLeft > 0),
      );
      await page!.keyboard.press('0');
      await page!.screenshot({ path: resolve('artifacts/local-image-preview.png') });
      await page!.locator('.chat-local-image').click();
      assert.equal(
        await page!.getByRole('tab', { name: '预览 image.png · 消息快照', exact: true }).count(),
        1,
      );
    });
    await t.test('查看当前文件进入文件树，原消息仍展示保存的版本', async () => {
      const second = await sharp({
        create: { width: 400, height: 300, channels: 4, background: '#557bb5' },
      })
        .png()
        .toBuffer();
      await writeFile(path, second);
      await page!.getByRole('button', { name: '查看当前文件', exact: true }).click();
      await page!.waitForFunction(
        () =>
          document.querySelector<HTMLImageElement>('.image-viewer-stage img')?.naturalWidth === 400,
      );
      await page!.getByRole('tab', { name: '预览 image.png · 消息快照', exact: true }).click();
      await page!.waitForFunction(
        () =>
          document.querySelector<HTMLImageElement>('.image-viewer-stage img')?.naturalWidth ===
          1000,
      );
      assert.equal(
        await page!
          .locator('.chat-local-image img')
          .evaluate((node) => (node as HTMLImageElement).naturalWidth),
        1000,
      );
      await page!.screenshot({ path: resolve('artifacts/local-image-snapshot.png') });
    });
    await t.test('窄栏仍能缩放，切到新会话不残留旧图片', async () => {
      await page!.setViewportSize({ width: 1120, height: 800 });
      await page!.getByRole('button', { name: '适应窗口', exact: true }).click();
      assert.equal(
        await page!
          .locator('.image-viewer-toolbar')
          .evaluate((node) => node.scrollWidth <= node.clientWidth + 1),
        true,
      );
      await page!.screenshot({ path: resolve('artifacts/local-image-narrow.png') });
      await page!.getByRole('button', { name: /新建会话/ }).click();
      await page!.locator('.chat-local-image').waitFor({ state: 'hidden' });
      assert.equal(await page!.locator('.image-snapshot-header').count(), 0);
      await page!.locator('.sidebar-session').filter({ hasText: '验证本地图片' }).click();
      await page!.locator('.chat-local-image:not([disabled])').waitFor();
    });
    await t.test('删除原文件并重启，历史图片仍可查看', async () => {
      await rm(path);
      await app!.close();
      page = await launch();
      await page.locator('.sidebar-session').filter({ hasText: '验证本地图片' }).click();
      await page.locator('.chat-local-image:not([disabled])').waitFor();
      await page.locator('.chat-local-image').click();
      await page.waitForFunction(
        () =>
          document.querySelector<HTMLImageElement>('.image-viewer-stage img')?.naturalWidth ===
          1000,
      );
    });
    assert.deepEqual(errors, []);
  } catch (error) {
    await page?.screenshot({ path: resolve('artifacts/local-image-failure.png') }).catch(() => {});
    throw error;
  } finally {
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
    await app?.close();
    assert.equal(resolve(dirname(profile)), resolve(tmpdir()));
    assert.ok(basename(profile).startsWith('limea-local-image-ui-'));
    await rm(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
  }
});
