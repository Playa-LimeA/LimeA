import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type ServerResponse } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import sharp from 'sharp';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright';
import type { DesktopApi } from '../src/shared/contracts/app.ts';
import { protocolStream } from './fixtures/model-protocol-stream.ts';
import { outputFence } from './fixtures/output-views.ts';
import { DESKTOP_IPC } from '../src/shared/protocol/desktop-ipc.ts';
declare const window: Window & { limea: DesktopApi };
type AnnotationProbe = { release?: () => void; calls: number };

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
  let responseReady = Promise.withResolvers<ServerResponse>();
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
    LIMEA_SKIP_FIRST_LAUNCH: '1',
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
      await page!.locator('.image-zoom-trigger').click();
      const slider = page!.getByRole('slider', { name: '缩放比例' });
      await slider.press('Home');
      assert.match(await page!.locator('.image-zoom-trigger').innerText(), /10%/);
      await slider.press('ArrowRight');
      assert.match(await page!.locator('.image-zoom-trigger').innerText(), /25%/);
      await slider.press('End');
      assert.match(await page!.locator('.image-zoom-trigger').innerText(), /800%/);
      await page!.getByRole('button', { name: '适应窗口', exact: true }).click();
      const fitLabel = await page!.locator('.image-zoom-trigger').innerText();
      await page!.keyboard.press('Escape');
      await page!.locator('.image-zoom-trigger').click();
      assert.equal(await page!.locator('.image-zoom-trigger').innerText(), fitLabel);
      const fitScale = await page!.locator('.image-viewer-stage img').evaluate((node) => {
        const image = node as HTMLImageElement;
        return image.getBoundingClientRect().width / image.naturalWidth;
      });
      const zoomStops = [0.1, 0.25, 0.5, 0.75, 1, 1.5, 2, 4, 8];
      for (const [key, direction] of [
        ['ArrowLeft', -1],
        ['ArrowDown', -1],
        ['ArrowRight', 1],
        ['ArrowUp', 1],
      ] as const) {
        const expectedScale =
          direction === 1
            ? (zoomStops.find((stop) => stop > fitScale + 0.00001) ?? fitScale)
            : (zoomStops.findLast((stop) => stop < fitScale - 0.00001) ?? fitScale);
        await slider.press(key);
        assert.equal(
          await page!.locator('.image-zoom-trigger').innerText(),
          `${Math.round(expectedScale * 100)}%`,
          key,
        );
        assert.equal(
          await page!
            .getByRole('button', { name: '适应窗口', exact: true })
            .getAttribute('aria-pressed'),
          'false',
        );
        await page!.getByRole('button', { name: '适应窗口', exact: true }).click();
      }
      // 拟合值不是档位时，点击已经显示在最近档位的滑块也必须确认该档。
      const nearestStop = [10, 25, 50, 75, 100, 150, 200, 400, 800][
        Number(await slider.getAttribute('aria-valuenow'))
      ];
      await slider.click();
      assert.equal(await page!.locator('.image-zoom-trigger').innerText(), `${nearestStop}%`);
      assert.equal(
        await page!
          .getByRole('button', { name: '适应窗口', exact: true })
          .getAttribute('aria-pressed'),
        'false',
      );
      await page!.getByRole('button', { name: '适应窗口', exact: true }).click();
      await page!.screenshot({ path: resolve('artifacts/local-image-zoom.png') });
      await page!.getByRole('button', { name: '原始大小 · 100%', exact: true }).click();
      await page!.keyboard.press('Escape');
      await page!.waitForFunction(() =>
        document.activeElement?.classList.contains('image-zoom-trigger'),
      );
      await page!.locator('.image-viewer-viewport').focus();
      const center = () =>
        page!.evaluate(() => {
          const viewport = document.querySelector('.image-viewer-viewport')!;
          const picture = document
            .querySelector('.image-viewer-stage img')!
            .getBoundingClientRect();
          const bounds = viewport.getBoundingClientRect();
          return {
            x: (bounds.left + viewport.clientWidth / 2 - picture.left) / picture.width,
            y: (bounds.top + viewport.clientHeight / 2 - picture.top) / picture.height,
          };
        });
      const previousCenter = await center();
      await page!.keyboard.press('+');
      assert.match(await page!.locator('.image-viewer-controls').innerText(), /150%/);
      const nextCenter = await center();
      assert.ok(
        Math.abs(previousCenter.x - nextCenter.x) < 0.003,
        JSON.stringify({ previousCenter, nextCenter }),
      );
      assert.ok(Math.abs(previousCenter.y - nextCenter.y) < 0.003);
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
    await t.test('查看与标注共用视野，框选与备注保存，折叠和空格平移不误画', async () => {
      const label = await page!.locator('.image-zoom-trigger').innerText();
      await page!.getByRole('button', { name: '标注', exact: true }).click();
      await page!.locator('.annotation-surface canvas').waitFor();
      assert.equal(await page!.locator('.image-zoom-trigger').innerText(), label);
      await page!.locator('.image-viewer-viewport').focus();
      await page!.keyboard.press('1');
      const viewport = (await page!.locator('.image-viewer-viewport').boundingBox())!;
      const picture = (await page!.locator('.image-viewer-stage img').boundingBox())!;
      const start = {
        x: Math.max(viewport.x, picture.x) + 30,
        y: Math.max(viewport.y, picture.y) + 30,
      };
      await page!.mouse.move(start.x, start.y);
      await page!.mouse.down();
      await page!.mouse.move(start.x + 65, start.y + 45, { steps: 5 });
      await page!.mouse.up();
      await page!.getByRole('textbox', { name: '第 1 处备注' }).fill('缩放后的区域');
      await page!.getByRole('button', { name: '查看', exact: true }).click();
      await page!
        .locator('.image-mode-toggle button[aria-pressed="true"]')
        .filter({ hasText: '查看' })
        .waitFor();
      assert.match(await page!.locator('.image-zoom-trigger').innerText(), /100%/);
      await page!.locator('.image-mode-toggle button').filter({ hasText: '标注' }).click();
      assert.equal(
        await page!.getByRole('textbox', { name: '第 1 处备注' }).inputValue(),
        '缩放后的区域',
      );
      const saved = await page!.evaluate(async () => {
        const session = (await window.limea.listSessions()).items[0]!;
        const message = (
          await window.limea.listMessages({ sessionId: session.sessionId })
        ).items.find((item) => item.role === 'assistant')!;
        return window.limea.getImageAnnotation({
          sessionId: session.sessionId,
          messageId: message.messageId,
          source: '预览 image.png',
        });
      });
      assert.ok(saved);
      assert.ok(
        Math.abs(saved.document.items[0]!.box.x - (start.x - picture.x) / picture.width) < 0.003,
      );
      assert.ok(Math.abs(saved.document.items[0]!.box.width - 65 / picture.width) < 0.003);
      const count = await page!.locator('.annotation-item').count();
      await page!.locator('.image-viewer-viewport').focus();
      await page!.keyboard.down('Space');
      await page!.mouse.move(viewport.x + 160, viewport.y + 150);
      await page!.mouse.down();
      await page!.mouse.move(viewport.x + 80, viewport.y + 80, { steps: 5 });
      await page!.mouse.up();
      await page!.keyboard.up('Space');
      assert.equal(await page!.locator('.annotation-item').count(), count);
      await page!.locator('.annotation-collapse').click();
      await page!.locator('.annotation-drawer-body').waitFor({ state: 'hidden' });
      await page!.locator('.annotation-collapse').click();
      await page!.getByRole('button', { name: '选择第 1 处标注' }).click();
      const drawerBefore = (await page!.locator('.annotation-drawer').boundingBox())!.height;
      await page!.getByRole('separator', { name: '调整标注列表高度' }).press('ArrowUp');
      const drawerAfter = (await page!.locator('.annotation-drawer').boundingBox())!.height;
      assert.notEqual(drawerBefore, drawerAfter);
      assert.match(await page!.locator('.image-zoom-trigger').innerText(), /100%/);
      await page!.locator('.image-viewer-viewport').focus();
      await page!.keyboard.press('0');
      await page!.screenshot({ path: resolve('artifacts/local-image-annotations.png') });
      await page!.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));
      await page!.screenshot({ path: resolve('artifacts/local-image-annotations-light.png') });
      await page!.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
      await page!.getByRole('button', { name: '查看', exact: true }).click();
    });
    await t.test('查看当前文件进入文件树，原消息仍展示保存的版本', async () => {
      const second = await sharp({
        create: { width: 400, height: 300, channels: 4, background: '#557bb5' },
      })
        .png()
        .toBuffer();
      await writeFile(path, second);
      await page!.getByRole('button', { name: '图片信息', exact: true }).click();
      await page!.getByRole('button', { name: '查看当前文件', exact: true }).click();
      await page!.keyboard.press('Escape');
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
      await page!.locator('.image-viewer-viewport').focus();
      await page!.keyboard.press('0');
      assert.equal(
        await page!
          .locator('.image-viewer-toolbar')
          .evaluate((node) => node.scrollWidth <= node.clientWidth + 1),
        true,
      );
      await page!.screenshot({ path: resolve('artifacts/local-image-narrow.png') });
      await page!.getByRole('button', { name: /新建会话/ }).click();
      await page!.locator('.chat-local-image').waitFor({ state: 'hidden' });
      assert.equal(await page!.locator('.annotation-panel').count(), 0);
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
      await page.locator('.image-mode-toggle button').filter({ hasText: '标注' }).click();
      await page.getByRole('button', { name: '选择第 1 处标注' }).click();
      assert.equal(
        await page.getByRole('textbox', { name: '第 1 处备注' }).inputValue(),
        '缩放后的区域',
      );
    });
    const waitProbe = async () => {
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        if (
          await app!.evaluate(() =>
            Boolean(
              (globalThis as typeof globalThis & { annotationProbe?: AnnotationProbe })
                .annotationProbe?.release,
            ),
          )
        )
          return;
        await delay(25);
      }
      assert.fail('标注测试请求没有进入等待状态');
    };
    const releaseProbe = () =>
      app!.evaluate(() => {
        const probe = (globalThis as typeof globalThis & { annotationProbe: AnnotationProbe })
          .annotationProbe;
        probe.release?.();
        delete probe.release;
      });
    await t.test('退出等待保存时锁定编辑，失败保留；丢弃后重开不编辑也可退出', async () => {
      await app!.evaluate(({ ipcMain }, channel) => {
        const state = globalThis as typeof globalThis & { annotationProbe: AnnotationProbe };
        state.annotationProbe = { calls: 0 };
        ipcMain.removeHandler(channel);
        ipcMain.handle(
          channel,
          () =>
            new Promise((_resolve, reject) => {
              state.annotationProbe.calls += 1;
              state.annotationProbe.release = () =>
                reject(new Error('annotation-test-save-failed'));
            }),
        );
      }, DESKTOP_IPC.imageAnnotationSave);
      await page!.getByRole('textbox', { name: '第 1 处备注' }).fill('保存失败的修改');
      await page!.getByRole('button', { name: '查看', exact: true }).click();
      await waitProbe();
      assert.equal(await page!.getByRole('textbox', { name: '第 1 处备注' }).isDisabled(), true);
      assert.equal(
        await page!.getByRole('button', { name: '撤销', exact: true }).isDisabled(),
        true,
      );
      const count = await page!.locator('.annotation-item').count();
      const area = (await page!.locator('.image-viewer-viewport').boundingBox())!;
      await page!.mouse.move(area.x + 35, area.y + 35);
      await page!.mouse.down();
      await page!.mouse.move(area.x + 80, area.y + 80, { steps: 4 });
      await page!.mouse.up();
      assert.equal(await page!.locator('.annotation-item').count(), count);
      await releaseProbe();
      await page!.getByRole('button', { name: '放弃更改并关闭' }).waitFor();
      assert.equal(
        await page!.getByRole('textbox', { name: '第 1 处备注' }).inputValue(),
        '保存失败的修改',
      );
      assert.equal(await page!.getByRole('textbox', { name: '第 1 处备注' }).isDisabled(), false);
      await page!.getByRole('button', { name: '放弃更改并关闭' }).click();
      await page!.waitForFunction(
        () =>
          document.querySelector('.image-mode-toggle button')?.getAttribute('aria-pressed') ===
          'true',
      );
      await page!.locator('.image-mode-toggle button').filter({ hasText: '标注' }).click();
      await page!.getByRole('button', { name: '选择第 1 处标注' }).click();
      assert.equal(
        await page!.getByRole('textbox', { name: '第 1 处备注' }).inputValue(),
        '缩放后的区域',
      );
      await page!.getByRole('button', { name: '查看', exact: true }).click();
      await page!.waitForFunction(
        () =>
          document.querySelector('.image-mode-toggle button')?.getAttribute('aria-pressed') ===
          'true',
      );
    });
    await t.test('退出标注使在途插入作废，重新进入可正常插入', async () => {
      await app!.evaluate(({ ipcMain }, channel) => {
        const state = globalThis as typeof globalThis & { annotationProbe: AnnotationProbe };
        state.annotationProbe = { calls: 0 };
        ipcMain.removeHandler(channel);
        ipcMain.handle(
          channel,
          () =>
            new Promise((resolve) => {
              state.annotationProbe.calls += 1;
              state.annotationProbe.release = () => resolve({ reason: 'version-changed' });
            }),
        );
      }, DESKTOP_IPC.imageAnnotationPlan);
      await page!.locator('.image-mode-toggle button').filter({ hasText: '标注' }).click();
      const composer = page!.locator('.cy-composer textarea');
      const previousDraft = await composer.inputValue();
      await page!.getByRole('button', { name: '插入草稿', exact: true }).click();
      await waitProbe();
      await page!.getByRole('button', { name: '查看', exact: true }).click();
      await releaseProbe();
      await page!.locator('.image-mode-toggle button').filter({ hasText: '标注' }).click();
      assert.equal(await composer.inputValue(), previousDraft);
      await page!.getByRole('button', { name: '插入草稿', exact: true }).click();
      await waitProbe();
      await releaseProbe();
      await page!.waitForFunction(() =>
        document
          .querySelector('.cy-composer .ant-sender-input-slot')
          ?.textContent?.includes('缩放后的区域'),
      );
      assert.equal(await page!.locator('.cy-composer .annotation-message-label').count(), 1);
      assert.match(await page!.locator('.annotation-panel-insert').innerText(), /仅清单/);
    });
    await t.test('图文列表闭合后才加载本地缩略图，并沿用授权和历史快照', async () => {
      const filename = '卡片 preview.png';
      const localPath = join(dirname(path), filename);
      const outsidePath = join(profile, 'outside.png');
      const picture = await sharp({
        create: { width: 360, height: 240, channels: 4, background: '#91bc70' },
      })
        .png()
        .toBuffer();
      await Promise.all([writeFile(localPath, picture), writeFile(outsidePath, picture)]);
      const cardTitle = '图文卡片本地预览';
      const prompt = '验证图文卡片本地图片';
      const fence = outputFence({
        v: 1,
        type: 'image-list',
        title: cardTitle,
        items: [
          {
            title: '工作区条目',
            description: '工作区图片可以打开消息快照。',
            image: { path: filename, alt: '卡片工作区图片' },
          },
          {
            title: '外部条目',
            description: '外部图片未授权时仍显示条目。',
            image: { path: pathToFileURL(outsidePath).href, alt: '卡片外部图片' },
          },
        ],
      });
      const card = () =>
        page!.locator('[data-output-view="image-list"]').filter({ hasText: cardTitle });
      const thumbnail = () => card().getByRole('button', { name: /卡片工作区图片.*在右侧查看/ });
      const openSnapshot = async () => {
        await thumbnail().click();
        await page!.getByRole('tab', { name: `${filename} · 消息快照`, exact: true }).waitFor();
        await page!.waitForFunction(
          () =>
            document.querySelector<HTMLImageElement>('.image-viewer-stage img')?.naturalWidth ===
            360,
        );
      };

      await page!.getByRole('button', { name: /新建会话/ }).click();
      responseReady = Promise.withResolvers<ServerResponse>();
      const composer = page!.locator('.cy-composer textarea');
      await composer.fill(prompt);
      await composer.press('Enter');
      const cardResponse = await responseReady.promise;
      cardResponse.write(
        protocolStream('chat-completions', { chunks: [fence.slice(0, -3)], finish: false }),
      );
      await page!.locator('.chat-output-pending').waitFor();
      assert.equal(await card().count(), 0);

      cardResponse.write(
        protocolStream('chat-completions', { chunks: ['```\n\n'], finish: false }),
      );
      await thumbnail().waitFor();
      assert.equal(await thumbnail().isEnabled(), true);
      assert.equal(await thumbnail().getByAltText('卡片工作区图片').count(), 1);
      const denied = card().getByRole('button', { name: /卡片外部图片.*图片不可用/ });
      await denied.waitFor();
      assert.equal(await denied.isDisabled(), true);
      assert.equal(await denied.locator('img').count(), 0);
      assert.equal(await card().getByRole('heading', { name: '外部条目', exact: true }).count(), 1);
      await openSnapshot();
      assert.equal(await page!.getByRole('button', { name: '停止', exact: true }).count(), 1);
      cardResponse.end(protocolStream('chat-completions', { finish: true }));
      await page!.getByRole('button', { name: '停止', exact: true }).waitFor({ state: 'hidden' });

      await rm(localPath);
      await app!.close();
      page = await launch();
      await page.locator('.sidebar-session').filter({ hasText: prompt }).click();
      await openSnapshot();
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
