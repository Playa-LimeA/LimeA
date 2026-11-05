import { DatabaseSync } from 'node:sqlite';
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
import { readProtocolStream } from './fixtures/read-protocol-stream.ts';
declare const window: Window & { limea: DesktopApi };

test(
  'command waiting accepts instructions, release-end preserves process, failures persist after reload',
  { timeout: 90000, skip: process.platform !== 'win32' },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'limea-command-lifecycle-'));
    const root = join(directory, 'workspace');
    await mkdir(root);
    let calls = 0,
      failureStarted = false;
    const received: string[] = [];
    const server = createServer(async (request, response) => {
      let body = '';
      for await (const chunk of request) body += chunk;
      received.push(body);
      calls++;
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      if (body.includes('后续工作') && !failureStarted) {
        failureStarted = true;
        response.end(
          readProtocolStream(
            'chat-completions',
            {
              command: 'Start-Sleep -Seconds 1; exit 7',
              completion_policy: 'detached',
              wait_for_output_ms: 0,
            },
            { name: 'shell', callId: 'failed-service' },
          ),
        );
        return;
      }
      response.end(
        calls === 1
          ? readProtocolStream(
              'chat-completions',
              {
                command: 'Start-Sleep -Seconds 60; exit 7',
                completion_policy: 'required',
                run_in_background: true,
                wait_for_output_ms: 0,
              },
              { name: 'shell', callId: 'long-build' },
            )
          : protocolStream('chat-completions', { chunks: ['已记录要求，等待任务结果。'] }),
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
      app.process().stderr?.on('data', (chunk) => console.log(String(chunk)));
      let page = await app.firstWindow();
      page.setDefaultTimeout(20000);
      const waitFor = async (predicate: (arg: string) => unknown, arg = '') => {
        for (let i = 0; i < 200; i++) {
          if (await page.evaluate(predicate, arg)) return;
          await new Promise((r) => setTimeout(r, 100));
        }
        throw new Error('Timed out: ' + predicate.toString());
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
          const shells = await window.limea.getCommandSettings();
          const shell = shells.installations.find((s) => s.dialect === 'pwsh' && s.available)!;
          await window.limea.saveCommandSettings(shell.id);
          const channel = (await window.limea.listModelServices())
            .flatMap((v) => v.channels)
            .find((c) => c.providerId === 'minimax-cn')!;
          const model = channel.models.find((m) => m.apiModelId === 'MiniMax-M3')!;
          await window.limea.saveModelSettings({
            name: 'Lifecycle fixture',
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
      await page.locator('.cy-composer textarea').waitFor();
      await app.evaluate(({ dialog }, root) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
      }, root);
      await page.getByRole('button', { name: /^选择目录:/ }).click();
      await page.getByRole('menuitem', { name: '添加', exact: true }).click();
      await page.getByRole('combobox', { name: /^权限:/ }).click();
      await page.getByRole('option', { name: /^完全访问/ }).click();
      await page.locator('.cy-composer textarea').fill('运行构建');
      await page.locator('.cy-composer textarea').press('Enter');
      await waitFor(async () => {
        const session = (await window.limea.listSessions()).items[0];
        return (
          session &&
          (await window.limea.commandRuntime({ action: 'snapshot', sessionId: session.sessionId }))
            .waiting
        );
      });
      const sessionId = await page.evaluate(
        async () => (await window.limea.listSessions()).items[0]!.sessionId,
      );
      const snapshot = () =>
        page.evaluate(
          (sessionId) => window.limea.commandRuntime({ action: 'snapshot', sessionId }),
          sessionId,
        );
      const initial = await snapshot();
      assert.equal(initial.records[0]!.completionPolicy, 'required');
      assert.ok(initial.runId);
      await page.getByRole('button', { name: '打开会话状态', exact: true }).click();
      const jobButton = page.locator(`[data-job-id="${initial.records[0]!.jobId}"]`);
      await jobButton.waitFor();
      assert.match(await jobButton.innerText(), /运行中/);
      await page.screenshot({ path: 'artifacts/command-status-board.png' });
      await jobButton.click();
      await waitFor(
        (executionId) => document.activeElement?.getAttribute('data-execution-id') === executionId,
        initial.records[0]!.executionId,
      );
      assert.equal(await page.locator('#session-status-panel').count(), 0);
      assert.equal(
        await page.locator('.command-tasks .chat-tool-trigger').getAttribute('aria-expanded'),
        'true',
      );
      await page.locator('.cy-composer textarea').fill('追加要求：只汇报实际结果');
      const lock = new DatabaseSync(join(directory, 'profile/storage/limea.sqlite'));
      lock.exec('BEGIN IMMEDIATE');
      try {
        await page.locator('.cy-composer__steer-button').click();
        await page.locator('.cy-composer textarea').fill('回执期间输入的新内容');
      } finally {
        lock.exec('COMMIT');
        lock.close();
      }
      await waitFor(
        async (sessionId) =>
          (await window.limea.commandRuntime({ action: 'snapshot', sessionId })).instructions.some(
            (t) => t.includes('追加要求'),
          ),
        sessionId,
      );
      await waitFor(
        async (sessionId) =>
          (await window.limea.commandRuntime({ action: 'snapshot', sessionId })).waiting,
        sessionId,
      );
      assert.equal((await snapshot()).runId, initial.runId);
      for (let i = 0; i < 200 && !received.some((t) => t.includes('追加要求')); i++)
        await new Promise((r) => setTimeout(r, 100));
      assert.ok(received.some((t) => t.includes('追加要求')));
      await waitFor(
        async (sessionId) =>
          (await window.limea.commandRuntime({ action: 'snapshot', sessionId })).waiting,
        sessionId,
      );
      assert.equal(
        await page.locator('.cy-composer textarea').inputValue(),
        '回执期间输入的新内容',
      );
      await page.locator('.cy-composer textarea').fill('跨会话追加要求');
      const crossLock = new DatabaseSync(join(directory, 'profile/storage/limea.sqlite'));
      crossLock.exec('BEGIN IMMEDIATE');
      try {
        await page.locator('.cy-composer__steer-button').click();
        await page.getByRole('button', { name: /^新建会话/ }).click();
        await page.locator('.cy-composer textarea').fill('另一个会话未发送的草稿');
      } finally {
        crossLock.exec('COMMIT');
        crossLock.close();
      }
      await waitFor(
        async (sessionId) =>
          (
            await window.limea.commandRuntime({ action: 'snapshot', sessionId })
          ).instructions.includes('跨会话追加要求'),
        sessionId,
      );
      for (let i = 0; i < 200 && !received.some((t) => t.includes('跨会话追加要求')); i++)
        await new Promise((r) => setTimeout(r, 100));
      assert.ok(received.some((t) => t.includes('跨会话追加要求')));
      assert.equal(
        await page.locator('.cy-composer textarea').inputValue(),
        '另一个会话未发送的草稿',
      );
      await page.locator(`[data-session-id="${sessionId}"]`).first().click();
      await waitFor(
        async (sessionId) =>
          (await window.limea.commandRuntime({ action: 'snapshot', sessionId })).waiting,
        sessionId,
      );
      assert.equal(await page.locator('.cy-composer textarea').inputValue(), '');
      const before = calls;
      await page.locator('.cy-composer textarea').fill('后续工作');
      const releaseLock = new DatabaseSync(join(directory, 'profile/storage/limea.sqlite'));
      releaseLock.exec('BEGIN IMMEDIATE');
      try {
        await page.getByRole('button', { name: /保留本轮后台任务并结束本轮/ }).click();
        await page.locator('.cy-composer textarea').fill('排队发送也不能清理的新草稿');
      } finally {
        releaseLock.exec('COMMIT');
        releaseLock.close();
      }
      await waitFor(
        async (sessionId) =>
          !(await window.limea.commandRuntime({ action: 'snapshot', sessionId })).runId,
        sessionId,
      );
      const detached = (await snapshot()).records.find(
        (r) => r.executionId === initial.records[0]!.executionId,
      )!;
      assert.equal(detached.completionPolicy, 'detached');
      assert.equal(detached.status, 'running', `unexpected stop: ${detached.terminationReason}`);
      assert.equal(detached.deadlineAt, initial.records[0]!.deadlineAt);
      // The queued request starts only after the originating run has ended.
      await waitFor(async (sessionId) => {
        const s = await window.limea.commandRuntime({ action: 'snapshot', sessionId });
        return !s.runId && s.records.some((r) => r.exitCode === 7);
      }, sessionId);
      assert.equal(
        await page.locator('.cy-composer textarea').inputValue(),
        '排队发送也不能清理的新草稿',
      );
      await page.evaluate(
        async ({ sessionId, jobId }) =>
          window.limea.controlCommand({ sessionId, input: { action: 'stop', job_id: jobId } }),
        { sessionId, jobId: detached.jobId! },
      );
      await page.reload();
      await page.locator('.cy-composer textarea').waitFor();
      await page.locator(`[data-session-id="${sessionId}"]`).first().click();
      const restored = (await snapshot()).records.find(
        (r) => r.executionId === detached.executionId,
      )!;
      assert.equal(restored.status, 'stopped');
      assert.equal(restored.completionPolicy, 'detached');
      await page.getByRole('button', { name: '打开会话状态', exact: true }).click();
      const restoredJob = page.locator(`[data-job-id="${restored.jobId}"]`);
      await restoredJob.waitFor();
      assert.match(await restoredJob.innerText(), /已停止/);
      await restoredJob.click();
      await waitFor(
        (executionId) => document.activeElement?.getAttribute('data-execution-id') === executionId,
        restored.executionId,
      );
      assert.equal(calls, before + 2, 'command failure must not start notification run');
      assert.deepEqual((await snapshot()).queued, []);
      await page.getByRole('button', { name: '标为已读', exact: true }).click();
      await page.reload();
      await page.locator('.cy-composer textarea').waitFor();
      assert.ok((await snapshot()).records.find((r) => r.exitCode === 7)?.noticeReadAt);
      const callsBeforeRestart = calls;
      await app.close();
      app = await electron.launch({
        executablePath: createRequire(import.meta.url)('electron') as string,
        args: [resolve('.')],
        env,
      });
      page = await app.firstWindow();
      page.setDefaultTimeout(20000);
      await page.locator('.cy-composer textarea').waitFor();
      await waitFor(async () => {
        try {
          return (await window.limea.listSessions()).items.length > 0;
        } catch {
          return false;
        }
      });
      assert.ok((await snapshot()).records.find((r) => r.exitCode === 7)?.noticeReadAt);
      assert.equal(calls, callsBeforeRestart, 'restart must not wake the model');
      await page.locator(`[data-session-id="${sessionId}"]`).first().click();
      await page.locator('.command-tasks .chat-tool-trigger').click();
      await mkdir(resolve('artifacts'), { recursive: true });
      await page.screenshot({ path: resolve('artifacts/command-lifecycle.png') });
    } catch (error) {
      console.error(error);
      throw error;
    } finally {
      await app?.close();
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
      await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  },
);
