import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { AddressInfo } from 'node:net';
import electronPath from 'electron';
import { _electron as electron } from 'playwright';
import type { DesktopApi } from '../src/shared/contracts/app.ts';
import { DESKTOP_IPC } from '../src/shared/protocol/desktop-ipc.ts';

test(
  '桌面偏好设置保存重启恢复，并控制真实模型请求次数和输出额度',
  { timeout: 90_000 },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'limea-model-preferences-ui-'));
    let application: Awaited<ReturnType<typeof electron.launch>> | undefined;
    let requests = 0;
    const budgets: unknown[] = [];
    const server = createServer(async (request, response) => {
      let body = '';
      for await (const chunk of request) body += chunk;
      budgets.push((JSON.parse(body) as Record<string, unknown>)['max_tokens']);
      requests++;
      response.writeHead(503, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify({ error: { code: 'service_unavailable_error', message: 'busy' } }),
      );
    });
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      LIMEA_DISABLE_SANDBOX_SETUP: '1',
      LIMEA_USER_DATA_DIR: directory,
      LIMEA_SKIP_FIRST_LAUNCH: '1',
    };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.ELECTRON_RENDERER_URL;
    const launch = async () => {
      application = await electron.launch({
        executablePath: electronPath as unknown as string,
        args: [resolve('.')],
        env,
      });
      const page = await application.firstWindow();
      page.setDefaultTimeout(20_000);
      await page.waitForFunction(() => Boolean(window.limea));
      await page.evaluate(async () => {
        const ready = Promise.withResolvers<void>();
        const accept = (state: { phase: string }) => {
          if (state.phase === 'shell-ready') ready.resolve();
          if (state.phase === 'failed') ready.reject(new Error('startup failed'));
        };
        const unsubscribe = window.limea.onStartupStateChanged(accept);
        try {
          accept(await window.limea.getStartupState());
          await ready.promise;
        } finally {
          unsubscribe();
        }
      });
      return page;
    };
    try {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const port = (server.address() as AddressInfo).port;
      let page = await launch();
      await page.getByRole('button', { name: '打开设置', exact: true }).first().click();
      await page.getByRole('button', { name: '常规', exact: true }).click();
      assert.equal(await page.getByRole('combobox', { name: '询问回答时限' }).count(), 0);
      await page.getByRole('button', { name: '偏好设置', exact: true }).click();
      const timeout = page.getByRole('combobox', { name: '请求总时限' });
      const retry = page.getByRole('combobox', { name: '自动重试次数' });
      await timeout.waitFor();
      await timeout.click();
      await page.getByRole('option', { name: '10 分钟', exact: true }).click();
      await retry.click();
      await page.getByRole('option', { name: '不重试', exact: true }).click();
      const mode = page.getByRole('combobox', { name: '上下文压缩方式' });
      const keepTurns = page.getByRole('combobox', { name: '保留最近轮数' });
      await mode.getByText('常规压缩').waitFor();
      await keepTurns.getByText('3 轮').waitFor();
      await keepTurns.click();
      await page.getByRole('option', { name: '5 轮', exact: true }).click();
      await keepTurns.getByText('5 轮').waitFor();
      await mode.click();
      await page.getByRole('option', { name: '索引压缩', exact: true }).click();
      await keepTurns.waitFor({ state: 'hidden' });
      const threshold = page.getByRole('slider', { name: '自动压缩阈值（%）' });
      const waitForThreshold = (value: number) =>
        page.waitForFunction((value) => {
          const slider = document.querySelector(
            '[role="slider"][aria-labelledby="context-compact-title"]',
          );
          return (
            slider?.getAttribute('aria-valuenow') === String(value) &&
            !slider.hasAttribute('data-disabled')
          );
        }, value);
      await waitForThreshold(80);
      assert.equal(await page.getByRole('button', { name: '保存', exact: true }).count(), 0);
      const track = await threshold.locator('xpath=ancestor::*[@data-slot="slider"]').boundingBox();
      const thumb = await threshold.boundingBox();
      assert.ok(track && thumb);
      await page.mouse.move(thumb.x + thumb.width / 2, thumb.y + thumb.height / 2);
      await page.mouse.down();
      await page.mouse.move(
        track.x + thumb.width / 2 + (track.width - thumb.width) * (64 / 90),
        thumb.y + thumb.height / 2,
      );
      const draggedThreshold = Number(await threshold.getAttribute('aria-valuenow'));
      assert.ok(draggedThreshold > 10 && draggedThreshold < 100 && draggedThreshold !== 80);
      assert.equal(
        await page.evaluate(
          async () =>
            (await (window.limea as unknown as DesktopApi).getModelPreferences())
              .contextCompactThresholdPercent,
        ),
        80,
        '拖动过程中不提交偏好',
      );
      await page.mouse.up();
      await waitForThreshold(draggedThreshold);
      assert.equal(
        await page.evaluate(
          async () =>
            (await (window.limea as unknown as DesktopApi).getModelPreferences())
              .contextCompactThresholdPercent,
        ),
        draggedThreshold,
        '松开后自动保存',
      );
      await threshold.press('ArrowLeft');
      const savedThreshold = draggedThreshold - 1;
      await waitForThreshold(savedThreshold);
      const output = page.getByRole('combobox', { name: '单次输出上限', exact: true });
      await output.getByText('不额外限制').waitFor();
      await output.click();
      await page.getByRole('option', { name: '自定义', exact: true }).click();
      const limit = page.getByRole('spinbutton', { name: '输出词元数', exact: true });
      await limit.fill('0');
      assert.equal(
        await page.getByRole('button', { name: '保存输出上限', exact: true }).isDisabled(),
        true,
      );
      await limit.fill('16384');
      await page.getByRole('button', { name: '保存输出上限', exact: true }).click();
      await page.waitForFunction(
        async () =>
          (await (window.limea as unknown as DesktopApi).getModelPreferences()).maxOutputTokens ===
          16384,
      );
      const askTimeout = page.getByRole('combobox', { name: '询问回答时限' });
      await askTimeout.click();
      await page.getByRole('option', { name: '1 分钟', exact: true }).click();
      await page.waitForFunction(
        async () =>
          (await (window.limea as unknown as DesktopApi).getAskSettings()).askAnswerTimeoutMs ===
          60_000,
      );
      await page.waitForFunction(
        async () =>
          (await (window.limea as unknown as DesktopApi).getModelPreferences()).retryCount === 0,
      );
      assert.deepEqual(
        await page.evaluate(() => (window.limea as unknown as DesktopApi).getModelPreferences()),
        {
          timeoutMs: 600_000,
          retryCount: 0,
          contextCompactionMode: 'index',
          contextCompactionKeepTurns: 5,
          contextCompactThresholdPercent: savedThreshold,
          maxOutputTokens: 16384,
        },
      );
      await mkdir(resolve('artifacts'), { recursive: true });
      await page.screenshot({ path: resolve('artifacts/model-preferences-settings.png') });
      await application.close();
      application = undefined;
      page = await launch();
      assert.deepEqual(
        await page.evaluate(() => (window.limea as unknown as DesktopApi).getModelPreferences()),
        {
          timeoutMs: 600_000,
          retryCount: 0,
          contextCompactionMode: 'index',
          contextCompactionKeepTurns: 5,
          contextCompactThresholdPercent: savedThreshold,
          maxOutputTokens: 16384,
        },
      );
      await page.getByRole('button', { name: '打开设置', exact: true }).first().click();
      await page.getByRole('button', { name: '偏好设置', exact: true }).click();
      const restoredMode = page.getByRole('combobox', { name: '上下文压缩方式' });
      await restoredMode.getByText('索引压缩').waitFor();
      await restoredMode.click();
      await page.getByRole('option', { name: '常规压缩', exact: true }).click();
      await page.getByRole('combobox', { name: '保留最近轮数' }).getByText('5 轮').waitFor();
      await page.getByRole('combobox', { name: '请求总时限' }).getByText('10 分钟').waitFor();
      await page.getByRole('combobox', { name: '自动重试次数' }).getByText('不重试').waitFor();
      assert.equal(
        await page.getByRole('slider', { name: '自动压缩阈值（%）' }).getAttribute('aria-valuenow'),
        String(savedThreshold),
      );
      await page.getByRole('combobox', { name: '询问回答时限' }).getByText('1 分钟').waitFor();
      await page
        .getByRole('combobox', { name: '单次输出上限', exact: true })
        .getByText('自定义')
        .waitFor();
      assert.equal(
        await page.getByRole('spinbutton', { name: '输出词元数', exact: true }).inputValue(),
        '16384',
      );
      await page.evaluate(async (baseURL) => {
        const channel = (await window.limea.listModelServices())
          .flatMap((vendor) => vendor.channels)
          .find((item) => item.providerId === 'deepseek');
        assertExists(channel);
        const model = channel.models[0];
        assertExists(model);
        await window.limea.saveModelSettings({
          providerId: channel.providerId,
          name: 'Preferences test',
          protocol: 'chat-completions',
          baseURL,
          apiKey: 'test-only',
          makeActive: true,
          defaultOfferingId: model.offeringId,
          models: [{ offeringId: model.offeringId, settings: {} }],
        });
        function assertExists<T>(value: T): asserts value is NonNullable<T> {
          if (!value) throw new Error('fixture unavailable');
        }
      }, `http://127.0.0.1:${port}/v1`);
      await page.reload();
      const input = page.locator('.cy-composer textarea');
      await input.fill('测试');
      await input.press('Enter');
      const interrupted = page.locator('.chat-process[data-interrupted]');
      const trigger = interrupted.locator('.chat-process-trigger[aria-expanded="false"]');
      await trigger.getByText('已中断', { exact: true }).waitFor();
      await page.locator('.model-request-notice').waitFor({ state: 'hidden' });
      await trigger.click();
      await interrupted
        .locator('.interrupted-request-notice')
        .getByRole('button', { name: '查看详情' })
        .waitFor();
      assert.equal(requests, 1);
      assert.deepEqual(budgets, [16384]);
      await page.getByRole('button', { name: '打开设置', exact: true }).first().click();
      await page.getByRole('button', { name: '偏好设置', exact: true }).click();
      await page.getByRole('combobox', { name: '单次输出上限', exact: true }).click();
      await page.getByRole('option', { name: '不额外限制', exact: true }).click();
      await page.waitForFunction(
        async () =>
          (await (window.limea as unknown as DesktopApi).getModelPreferences()).maxOutputTokens ===
          null,
      );
      assert.equal(
        await page.getByRole('spinbutton', { name: '输出词元数', exact: true }).count(),
        0,
      );
      await application.evaluate(({ ipcMain }, channel) => {
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel, () => {
          throw new Error('preferences-test-save-failed');
        });
      }, DESKTOP_IPC.saveModelPreferences);
      await page.getByRole('slider', { name: '自动压缩阈值（%）' }).press('ArrowRight');
      await page.getByRole('alert').filter({ hasText: '偏好设置读取或保存失败' }).waitFor();
      assert.equal(
        await page.getByRole('slider', { name: '自动压缩阈值（%）' }).getAttribute('aria-valuenow'),
        String(savedThreshold),
      );
      assert.equal(
        await page.evaluate(
          async () =>
            (await (window.limea as unknown as DesktopApi).getModelPreferences())
              .contextCompactThresholdPercent,
        ),
        savedThreshold,
        '保存失败时回退到已持久化的值',
      );
    } finally {
      await application?.close().catch(() => {});
      await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
      assert.ok(
        resolve(directory).startsWith(resolve(join(tmpdir(), 'limea-model-preferences-ui-'))),
      );
      await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  },
);
