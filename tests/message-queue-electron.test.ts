import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { _electron as electron, type ElectronApplication } from 'playwright';
import type { DesktopApi } from '../src/shared/contracts/app.ts';
import { protocolStream } from './fixtures/model-protocol-stream.ts';
declare const window: Window & { limea: DesktopApi };

test(
  '运行中消息进入队列，引导插入同一轮过程区，停止后暂停并显式继续',
  { timeout: 120000 },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'limea-message-queue-'));
    const root = join(directory, 'workspace');
    await mkdir(root);
    const received: string[] = [];
    const gates: PromiseWithResolvers<void>[] = [];
    const gate = () => {
      const value = Promise.withResolvers<void>();
      gates.push(value);
      return value;
    };
    let first = gate();
    const server = createServer(async (request, response) => {
      let body = '';
      for await (const chunk of request) body += chunk;
      received.push(body);
      const index = received.length;
      // 按最后一条真人消息回答（跳过每步追加的运行时提示）；第 1 次请求等待测试放行。
      const messages = (JSON.parse(body) as { messages: { role: string; content: unknown }[] })
        .messages;
      const last =
        messages
          .filter((m) => m.role === 'user')
          .map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)))
          .filter(
            (text) => !text.startsWith('Runtime notice') && !text.startsWith('[LimeA runtime'),
          )
          .at(-1) ?? '';
      if (index === 1) await first.promise;
      if (last.includes('长任务')) await gates.at(-1)!.promise;
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.end(
        protocolStream('chat-completions', {
          chunks: [
            index === 1
              ? '看似最终的回复'
              : last.includes('之后再做')
                ? '继续后的回复'
                : last.includes('排队一')
                  ? '第二轮完成'
                  : last.includes('顺便检查')
                    ? '已按调整完成'
                    : '好的',
          ],
        }),
      );
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      LIMEA_USER_DATA_DIR: join(directory, 'profile'),
      LIMEA_DISABLE_SANDBOX_SETUP: '1',
    };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.ELECTRON_RENDERER_URL;
    let app: ElectronApplication | undefined;
    try {
      app = await electron.launch({
        executablePath: createRequire(import.meta.url)('electron') as string,
        args: [resolve('.')],
        env,
      });
      const page = await app.firstWindow();
      page.setDefaultTimeout(20000);
      const waitFor = async (predicate: (arg: string) => unknown, arg = '') => {
        for (let i = 0; i < 200; i++) {
          if (await page.evaluate(predicate, arg)) return;
          await new Promise((r) => setTimeout(r, 100));
        }
        throw new Error('Timed out: ' + predicate.toString());
      };
      const until = async (check: () => boolean) => {
        for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 100));
        assert.ok(check());
      };
      await page.locator('.cy-composer textarea').waitFor();
      await waitFor(async () => {
        try {
          return (await window.limea.listModelServices()).length > 0;
        } catch {
          return false;
        }
      });
      await page.evaluate(
        async (baseURL) => {
          const channel = (await window.limea.listModelServices())
            .flatMap((v) => v.channels)
            .find((c) => c.providerId === 'minimax-cn')!;
          const model = channel.models.find((m) => m.apiModelId === 'MiniMax-M3')!;
          await window.limea.saveModelSettings({
            name: 'Queue fixture',
            providerId: channel.providerId,
            protocol: 'chat-completions',
            baseURL,
            apiKey: 'fixture-only',
            makeActive: true,
            defaultOfferingId: model.offeringId,
            models: [{ offeringId: model.offeringId, settings: { maxOutputTokens: 128 } }],
          });
        },
        `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
      );
      await page.reload();
      const composer = page.locator('.cy-composer textarea');
      await composer.waitFor();
      await app.evaluate(({ dialog }, root) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
      }, root);
      await page.getByRole('button', { name: /^选择目录:/ }).click();
      await page.getByRole('menuitem', { name: '添加', exact: true }).click();

      await composer.fill('第一条');
      await composer.press('Enter');
      await until(() => received.length === 1);
      // 运行中发送进入队列：持久入队成功才清空草稿，不影响当前运行。
      await composer.fill('排队一');
      await composer.press('Enter');
      const queue = page.locator('.cy-input-queue');
      await queue.getByText('排队一').waitFor();
      assert.equal(await composer.inputValue(), '');
      await composer.fill('顺便检查');
      await composer.press('Enter');
      const steerItem = queue.locator('.cy-input-queue__item', { hasText: '顺便检查' });
      await steerItem.waitFor();
      await steerItem.getByRole('button', { name: '引导' }).click();
      await steerItem.getByText('等待引导').waitFor();
      await page.screenshot({ path: 'artifacts/message-queue-panel.png' });
      first.resolve();

      // 引导被下一次请求纳入，同一轮继续；正常完成后队列逐条开启下一轮。
      await until(() => received.some((body) => body.includes('顺便检查')));
      await page.locator('.chat-assistant-content', { hasText: '第二轮完成' }).first().waitFor();
      const sessionId = await page.evaluate(
        async () => (await window.limea.listSessions()).items[0]!.sessionId,
      );
      await waitFor(
        async (sessionId) =>
          (await window.limea.sessionInput({ action: 'snapshot', sessionId })).queue.items
            .length === 0,
        sessionId,
      );
      const users = await page.evaluate(
        async (sessionId) =>
          (await window.limea.listMessages({ sessionId, limit: 20 })).items
            .filter((m) => m.role === 'user')
            .map((m) => m.content),
        sessionId,
      );
      assert.deepEqual(users, ['第一条', '排队一'], '引导不新增轮次');
      // 第一轮已完成：过程区收起，摘要注明收到的调整，最终回复留在折叠区外。
      const firstProcess = page.locator('.chat-process').first();
      assert.match(await firstProcess.innerText(), /收到 1 条调整/);
      await page.locator('.chat-assistant-content', { hasText: '已按调整完成' }).first().waitFor();
      await firstProcess.locator('.chat-process-trigger').click();
      await page.locator('.chat-steer', { hasText: '顺便检查' }).waitFor();
      await page.screenshot({ path: 'artifacts/message-queue-steer.png' });

      // 停止是会话级：暂停队列并取消运行，显式继续后才派发。
      gate();
      await composer.fill('长任务');
      await composer.press('Enter');
      await until(() => received.some((body) => body.includes('长任务')));
      await composer.fill('之后再做');
      await composer.press('Enter');
      await queue.getByText('之后再做').waitFor();
      await page.locator('.cy-composer').getByRole('button', { name: '停止', exact: true }).click();
      await queue.getByText('已停止，排队消息暂停发送').waitFor();
      gates.at(-1)!.resolve();
      await new Promise((r) => setTimeout(r, 500));
      assert.ok(!received.some((body) => body.includes('之后再做')), '暂停期间不派发');
      await page.screenshot({ path: 'artifacts/message-queue-paused.png' });
      await queue.getByRole('button', { name: '继续发送' }).click();
      await page.locator('.chat-assistant-content', { hasText: '继续后的回复' }).first().waitFor();
      await waitFor(
        async (sessionId) =>
          (await window.limea.sessionInput({ action: 'snapshot', sessionId })).queue.items
            .length === 0,
        sessionId,
      );
      first = gate();
    } finally {
      for (const value of gates) value.resolve();
      await app?.close();
      server.close();
      await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  },
);
