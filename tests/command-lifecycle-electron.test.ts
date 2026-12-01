import { createProjectFromOpenMenu } from './fixtures/create-project.ts';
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
import { seedProcessDensity } from './fixtures/process-density.ts';
import { DESKTOP_IPC } from '../src/shared/protocol/desktop-ipc.ts';
import type { IpcMainInvokeEvent } from 'electron';
import type {
  CommandRuntimeRequest,
  CommandRuntimeSnapshot,
} from '../src/shared/contracts/command-runtime.ts';
declare const window: Window & { limea: DesktopApi };

test(
  'command waiting accepts instructions, release-end preserves process, failures persist after reload',
  { timeout: 90000, skip: process.platform !== 'win32' },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'limea-command-lifecycle-'));
    await seedProcessDensity(join(directory, 'profile'), 'compact');
    const root = join(directory, 'workspace');
    await mkdir(root);
    let calls = 0,
      failureStarted = false,
      successStarted = false;
    const received: string[] = [];
    let observedJobId: string | null = null;
    let inspected = false;
    const server = createServer(async (request, response) => {
      let body = '';
      for await (const chunk of request) body += chunk;
      received.push(body);
      calls++;
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      if (body.includes('追加要求') && observedJobId && !inspected) {
        inspected = true;
        response.end(
          readProtocolStream(
            'chat-completions',
            { action: 'status', job_id: observedJobId },
            { name: 'job', callId: 'inspect-long-build' },
          ),
        );
        return;
      }
      if (body.includes('历史成功任务') && !successStarted) {
        successStarted = true;
        response.end(
          readProtocolStream(
            'chat-completions',
            {
              command: [
                'Start-Sleep -Seconds 1',
                '[Console]::WriteLine("historical-start")',
                '[Console]::WriteLine("x" * 8500)',
                '[Console]::WriteLine("historical-success")',
                '[Console]::Error.WriteLine("historical-diagnostic")',
                'exit 0',
              ].join('; '),
              completion_policy: 'detached',
              wait_for_output_ms: 0,
            },
            { name: 'shell', callId: 'historical-success' },
          ),
        );
        return;
      }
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
      LIMEA_SKIP_FIRST_LAUNCH: '1',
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
      await createProjectFromOpenMenu(page);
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
      observedJobId = initial.records[0]!.jobId;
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
      assert.equal(await page.locator('.command-tasks').count(), 0);
      assert.equal(
        await page
          .locator(`[data-execution-id="${initial.records[0]!.executionId}"]`)
          .getAttribute('aria-expanded'),
        'true',
      );
      assert.ok(await page.getByRole('button', { name: '停止任务', exact: true }).isVisible());
      // 运行中发送进入会话队列；回执迟到期间输入的新草稿不被清除。
      const queueItem = (text: string) =>
        page.locator('.cy-input-queue__item', { hasText: text }).first();
      const queued = (text: string) =>
        waitFor(
          async (arg) => {
            const [sessionId, text] = JSON.parse(arg) as [string, string];
            return (
              await window.limea.sessionInput({ action: 'snapshot', sessionId })
            ).queue.items.some((item) => item.content === text);
          },
          JSON.stringify([sessionId, text]),
        );
      await page.locator('.cy-composer textarea').fill('追加要求：只汇报实际结果');
      const lock = new DatabaseSync(join(directory, 'profile/storage/limea.sqlite'));
      lock.exec('BEGIN IMMEDIATE');
      try {
        await page.locator('.cy-composer textarea').press('Enter');
        await page.locator('.cy-composer textarea').fill('回执期间输入的新内容');
      } finally {
        lock.exec('COMMIT');
        lock.close();
      }
      await queued('追加要求：只汇报实际结果');
      // 等待命令期间点“引导”，下一次模型请求纳入，不结束当前运行。
      await queueItem('追加要求：只汇报实际结果').getByRole('button', { name: '引导' }).click();
      for (let i = 0; i < 200 && !received.some((t) => t.includes('追加要求')); i++)
        await new Promise((r) => setTimeout(r, 100));
      assert.ok(received.some((t) => t.includes('追加要求')));
      await waitFor(
        async (sessionId) =>
          (await window.limea.commandRuntime({ action: 'snapshot', sessionId })).waiting,
        sessionId,
      );
      assert.equal((await snapshot()).runId, initial.runId);
      await page
        .locator('.chat-activity-text')
        .filter({ hasText: /^等待后台命令$/ })
        .waitFor();
      assert.equal(
        await page.locator('.cy-composer textarea').inputValue(),
        '回执期间输入的新内容',
      );
      await page.locator('.cy-composer textarea').fill('跨会话追加要求');
      const crossLock = new DatabaseSync(join(directory, 'profile/storage/limea.sqlite'));
      crossLock.exec('BEGIN IMMEDIATE');
      try {
        await page.locator('.cy-composer textarea').press('Enter');
        await page.getByRole('button', { name: /^新建会话/ }).click();
        await page.locator('.cy-composer textarea').fill('另一个会话未发送的草稿');
      } finally {
        crossLock.exec('COMMIT');
        crossLock.close();
      }
      // 迟到回执只更新原会话的队列，不清除另一个会话的草稿。
      await queued('跨会话追加要求');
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
      await queueItem('跨会话追加要求').getByRole('button', { name: '引导' }).click();
      for (let i = 0; i < 200 && !received.some((t) => t.includes('跨会话追加要求')); i++)
        await new Promise((r) => setTimeout(r, 100));
      assert.ok(received.some((t) => t.includes('跨会话追加要求')));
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
      assert.equal(
        await page.evaluate(
          () => document.activeElement?.querySelector('.chat-tool-kind')?.textContent,
        ),
        '命令',
      );
      const duplicateTriggers = page.locator(`[data-execution-id="${restored.executionId}"]`);
      assert.equal(
        await duplicateTriggers.count(),
        2,
        '原始命令和后续状态查询都可显示，但只定位原命令',
      );
      for (const trigger of await duplicateTriggers.all()) {
        const kind = await trigger.locator('.chat-tool-kind').textContent();
        assert.equal(
          await trigger.getAttribute('aria-expanded'),
          kind === '命令' ? 'true' : 'false',
        );
      }
      assert.equal(calls, before + 2, 'command failure must not start notification run');
      assert.deepEqual((await snapshot()).queued, []);
      const failed = (await snapshot()).records.find((record) => record.exitCode === 7)!;
      await page.getByRole('button', { name: '打开会话状态', exact: true }).click();
      await page.locator(`[data-job-id="${failed.jobId}"]`).click();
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
      assert.equal(await page.locator('.command-tasks').count(), 0);
      // A terminal job leaving the recent-history snapshot must never regain its old
      // "running" result. Reopened history reads current facts from the existing API.
      await page.locator('.cy-composer textarea').fill('历史成功任务');
      await page.locator('.cy-composer textarea').press('Enter');
      await waitFor(
        async (sessionId) =>
          (await window.limea.commandRuntime({ action: 'snapshot', sessionId })).records.some(
            (record) => record.command.includes('historical-success') && record.status === 'exited',
          ),
        sessionId,
      );
      const successful = (await snapshot()).records.find((record) =>
        record.command.includes('historical-success'),
      )!;
      await page.getByRole('button', { name: '打开会话状态', exact: true }).click();
      await page.locator(`[data-job-id="${successful.jobId}"]`).click();
      const successfulTool = page.locator(`[data-execution-id="${successful.executionId}"]`);
      await successfulTool.waitFor();
      await waitFor(
        (executionId) =>
          document
            .querySelector(`[data-execution-id="${executionId}"]`)
            ?.textContent?.includes('已退出'),
        successful.executionId,
      );
      await app.evaluate(
        ({ ipcMain }, { channel, executionId }) => {
          const handlers = (
            ipcMain as unknown as {
              _invokeHandlers: Map<
                string,
                (
                  event: IpcMainInvokeEvent,
                  input: CommandRuntimeRequest,
                ) => Promise<CommandRuntimeSnapshot>
              >;
            }
          )._invokeHandlers;
          const original = handlers.get(channel)!;
          Reflect.set(ipcMain, 'historyEvictionProbe', 0);
          ipcMain.removeHandler(channel);
          ipcMain.handle(channel, async (event, input: CommandRuntimeRequest) => {
            const result = await original(event, input);
            Reflect.set(
              ipcMain,
              'historyEvictionProbe',
              Number(Reflect.get(ipcMain, 'historyEvictionProbe')) + 1,
            );
            return {
              ...result,
              records: result.records.filter(
                (record: { executionId: string }) => record.executionId !== executionId,
              ),
            };
          });
        },
        { channel: DESKTOP_IPC.commandRuntime, executionId: successful.executionId },
      );
      let filtered = false;
      for (let attempt = 0; attempt < 100; attempt++) {
        if (
          await app.evaluate(
            ({ ipcMain }) => Number(Reflect.get(ipcMain, 'historyEvictionProbe')) > 0,
          )
        ) {
          filtered = true;
          break;
        }
        await new Promise((done) => setTimeout(done, 100));
      }
      assert.equal(filtered, true, '确认共享轮询已收到不再包含旧任务的快照');
      await waitFor(
        (executionId) =>
          document
            .querySelector(`[data-execution-id="${executionId}"]`)
            ?.textContent?.includes('已退出'),
        successful.executionId,
      );
      await page.reload();
      await page.locator(`[data-session-id="${sessionId}"]`).first().click();
      const process = page.locator('.chat-process').last();
      if (
        (await process.locator('.chat-process-trigger').getAttribute('aria-expanded')) === 'false'
      )
        await process.locator('.chat-process-trigger').click();
      await process.locator('button.chat-summary[aria-expanded="false"]').click();
      const reopened = page.locator(`[data-execution-id="${successful.executionId}"]`);
      await reopened.waitFor();
      assert.match(await reopened.innerText(), /已移交后台，展开查看状态/);
      await reopened.click();
      await waitFor(
        (executionId) =>
          document
            .querySelector(`[data-execution-id="${executionId}"]`)
            ?.textContent?.includes('已退出'),
        successful.executionId,
      );
      const reopenedCard = page.locator('.chat-tool').filter({ has: reopened });
      await reopenedCard.getByRole('button', { name: '从头读取', exact: true }).click();
      const output = reopenedCard.locator('.command-output');
      await output.filter({ hasText: 'historical-diagnostic' }).waitFor();
      assert.match(await output.textContent(), /^historical-start/);
      assert.doesNotMatch(await output.textContent(), /historical-success/);
      assert.ok(await output.evaluate((element) => element.scrollWidth > element.clientWidth));
      const next = reopenedCard.getByRole('button', { name: '下一页', exact: true });
      await next.click();
      await output.filter({ hasText: 'historical-success' }).waitFor();
      assert.doesNotMatch(await output.textContent(), /historical-diagnostic/);
      assert.equal(await next.count(), 0);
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
