import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import electronPath from 'electron';
import { _electron as electron, type ElectronApplication } from 'playwright';
import type { DesktopApi } from '../src/shared/contracts/app.ts';
import { DESKTOP_IPC } from '../src/shared/protocol/desktop-ipc.ts';
import { protocolStream } from './fixtures/model-protocol-stream.ts';

test(
  '角色管理：启用小柠、预览、导入编辑、失败保留草稿、重启恢复与回到默认助手',
  { timeout: 90_000 },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'limea-character-ui-'));
    const env = {
      ...process.env,
      LIMEA_USER_DATA_DIR: directory,
      LIMEA_DISABLE_SANDBOX_SETUP: '1',
    };
    delete env['ELECTRON_RUN_AS_NODE'];
    delete env['ELECTRON_RENDERER_URL'];
    let app: ElectronApplication | undefined;
    const errors: string[] = [];
    const requests: { messages: { role: string; content: string }[] }[] = [];
    let onRequest: ((body: (typeof requests)[number]) => void) | undefined;
    const server = createServer(async (request, response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      requests.push(body);
      onRequest?.(body);
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.end(protocolStream('chat-completions'));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const endpoint = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
    async function launch() {
      app = await electron.launch({
        executablePath: electronPath as unknown as string,
        args: [resolve('.')],
        env: Object.fromEntries(
          Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined),
        ),
      });
      const page = await app.firstWindow();
      page.on('pageerror', (error) => errors.push(error.message));
      await page.waitForFunction(
        async () =>
          (await (window as unknown as { limea: DesktopApi }).limea.getStartupState()).phase ===
          'shell-ready',
      );
      await page.locator('.sidebar-settings').click();
      await page.getByRole('button', { name: '角色管理', exact: true }).click();
      await page.getByRole('radio', { name: /默认助手/ }).waitFor();
      return page;
    }
    const settings = (page: Awaited<ReturnType<typeof launch>>) =>
      page.evaluate(() =>
        (window as unknown as { limea: DesktopApi }).limea.getCharacterSettings(),
      );
    async function sendMessage(page: Awaited<ReturnType<typeof launch>>, requestKey: string) {
      const received = Promise.withResolvers<(typeof requests)[number]>();
      onRequest = received.resolve;
      const timeout = setTimeout(
        () => received.reject(new Error('model-request-not-received')),
        10_000,
      );
      const run = await page.evaluate(
        async (requestKey) =>
          (window as unknown as { limea: DesktopApi }).limea.startRun({
            sessionId: null,
            requestKey,
            content: '你好，请简单回复。',
          }),
        requestKey,
      );
      let body: (typeof requests)[number];
      try {
        body = await received.promise;
      } finally {
        clearTimeout(timeout);
        onRequest = undefined;
      }
      await page.waitForFunction(
        async (identity) => {
          const attempts = await (
            window as unknown as { limea: DesktopApi }
          ).limea.listModelAttempts(identity);
          return attempts.some((attempt) => attempt.status === 'succeeded');
        },
        { sessionId: run.session.sessionId, runId: run.run.runId },
      );
      const system = body.messages.find((message) => message.role === 'system');
      if (!system) {
        const diagnostics = await page.evaluate(
          async ({ sessionId, runId }) => {
            const api = (window as unknown as { limea: DesktopApi }).limea;
            return (await api.listModelAttempts({ sessionId, runId })).map((attempt) => ({
              status: attempt.status,
              failure: attempt.failure,
            }));
          },
          { sessionId: run.session.sessionId, runId: run.run.runId },
        );
        assert.fail(
          JSON.stringify({
            requestCount: requests.length,
            roles: requests.at(-1)?.messages.map((message) => message.role),
            keys: requests.at(-1) ? Object.keys(requests.at(-1)!) : [],
            diagnostics,
          }),
        );
      }
      return system.content;
    }
    try {
      let page = await launch();
      assert.equal(await page.getByRole('radio', { name: /默认助手/ }).isChecked(), true);
      await page.getByRole('radio', { name: /苏小柠/ }).check();
      await page.getByRole('button', { name: '保存角色设置', exact: true }).click();
      await page.getByRole('status').filter({ hasText: '角色设置已保存' }).waitFor();
      assert.equal((await settings(page)).state.mode, 'limia');
      await page.evaluate(async (baseURL) => {
        const api = (window as unknown as { limea: DesktopApi }).limea;
        const channel = (await api.listModelServices())
          .flatMap((vendor) => vendor.channels)
          .find((channel) => channel.providerId === 'deepseek');
        const model = channel?.models.find((model) => model.apiModelId === 'deepseek-v4-pro');
        if (!channel || !model) throw new Error('missing-character-test-model');
        await api.saveModelSettings({
          name: 'Character test',
          makeActive: true,
          providerId: channel.providerId,
          protocol: 'chat-completions',
          defaultOfferingId: model.offeringId,
          models: [{ offeringId: model.offeringId, settings: { maxOutputTokens: 128 } }],
          apiKey: 'character-test-only',
          baseURL,
        });
      }, endpoint);
      assert.match(await sendMessage(page, 'character-preset'), /^【角色基础人设】\n# 苏小柠/);
      await page.locator('.character-prompt-preview summary').first().click();
      assert.match(
        await page.locator('.character-prompt-preview pre').first().innerText(),
        /你是苏小柠/,
      );
      await mkdir(resolve('artifacts'), { recursive: true });
      await page.screenshot({ path: resolve('artifacts/characters-default.png') });
      await app!.close();
      app = undefined;
      page = await launch();
      assert.equal(await page.getByRole('radio', { name: /苏小柠/ }).isChecked(), true);

      await page.getByRole('button', { name: '复制为自定义', exact: true }).click();
      assert.match(await page.locator('#character-soul').inputValue(), /苏小柠/);
      await page.locator('#character-soul').fill('你是我的资料整理伙伴。');
      await page.locator('input[type="file"][aria-label="导入台词示例文件"]').setInputFiles({
        name: 'voice-examples.md',
        mimeType: 'text/markdown',
        buffer: Buffer.from('好呀，我先把主线理清楚。'),
      });
      await page.getByRole('status').filter({ hasText: '文件已载入' }).waitFor();
      assert.equal(
        await page.locator('#character-voiceExamples').inputValue(),
        '好呀，我先把主线理清楚。',
      );
      await page.getByRole('button', { name: '常规', exact: true }).click();
      await page.getByRole('button', { name: '角色管理', exact: true }).click();
      assert.equal(await page.locator('#character-soul').inputValue(), '你是我的资料整理伙伴。');
      await page.getByRole('button', { name: '保存角色设置', exact: true }).click();
      await page.getByRole('status').filter({ hasText: '角色设置已保存' }).waitFor();
      const saved = (await settings(page)).state;
      assert.equal(saved.mode, 'custom');
      assert.equal(saved.soul, '你是我的资料整理伙伴。');
      assert.equal(saved.voiceExamples, '好呀，我先把主线理清楚。');
      assert.ok(
        (await sendMessage(page, 'character-custom')).startsWith(
          '【角色基础人设】\n你是我的资料整理伙伴。\n\n【角色台词示例】\n好呀，我先把主线理清楚。',
        ),
      );

      await page.setViewportSize({ width: 850, height: 900 });
      await page.locator('.character-settings-page').evaluate((element) => {
        element.scrollTop = 0;
      });
      await page.screenshot({ path: resolve('artifacts/characters-custom-narrow.png') });
      assert.equal(
        await page
          .locator('.character-settings-page')
          .evaluate((element) => element.scrollWidth <= element.clientWidth),
        true,
      );
      await page.locator('input[type="file"][aria-label="导入角色人设文件"]').setInputFiles({
        name: 'too-large.md',
        mimeType: 'text/markdown',
        buffer: Buffer.alloc(256 * 1024 + 1),
      });
      await page.getByRole('alert').filter({ hasText: '无法导入' }).waitFor();
      assert.equal(await page.locator('#character-soul').inputValue(), saved.soul);

      await app!.evaluate(({ ipcMain }, channel) => {
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel, () => {
          throw new Error('character-test-save-failed');
        });
      }, DESKTOP_IPC.saveCharacterSettings);
      await page.locator('#character-soul').fill('这个未保存的草稿应该保留。');
      await page.getByRole('button', { name: '保存角色设置', exact: true }).click();
      await page.getByRole('alert').filter({ hasText: '保存失败' }).waitFor();
      assert.equal(
        await page.locator('#character-soul').inputValue(),
        '这个未保存的草稿应该保留。',
      );
      assert.deepEqual((await settings(page)).state, saved);

      await app!.close();
      app = undefined;
      page = await launch();
      assert.equal(await page.locator('#character-soul').inputValue(), saved.soul);
      assert.equal(
        await page.locator('#character-voiceExamples').inputValue(),
        saved.voiceExamples,
      );
      await page.getByRole('radio', { name: /默认助手/ }).check();
      await page.getByRole('button', { name: '保存角色设置', exact: true }).click();
      await page.getByRole('status').filter({ hasText: '角色设置已保存' }).waitFor();
      const neutral = (await settings(page)).state;
      assert.equal(neutral.mode, 'none');
      assert.equal(neutral.soul, saved.soul);
      const neutralInstructions = await sendMessage(page, 'character-neutral');
      assert.match(neutralInstructions, /^(宿主操作系统：|Host operating system:)/);
      assert.equal(neutralInstructions.includes('【角色基础人设】'), false);
      assert.deepEqual(errors, []);
    } finally {
      await app?.close();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
      assert.ok(directory.startsWith(join(tmpdir(), 'limea-character-ui-')));
      await rm(directory, { recursive: true, force: true });
    }
  },
);
