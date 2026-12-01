import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright';
import type { DesktopApi } from '../src/shared/contracts/app.ts';
import type { SubmitConversationCommandInput } from '../src/shared/contracts/conversation-commands.ts';
import { openDatabase } from '../src/infrastructure/database/open-database.ts';
import { protocolStream } from './fixtures/model-protocol-stream.ts';

declare const window: Window & { limea: DesktopApi };
const electronPath: string = createRequire(import.meta.url)('electron');

async function seed(directory: string) {
  const database = await openDatabase({
    databasePath: join(directory, 'storage/limea.sqlite'),
    migrationsDirectory: resolve('src/infrastructure/database/migrations'),
  });
  try {
    for (const [sessionId, count, mode] of [
      ['source', 3, 'work'],
      ['cancel-source', 3, 'work'],
      ['single', 1, 'work'],
      ['chat-mode', 2, 'chat'],
      ['empty', 0, 'work'],
    ] as const) {
      database.store.createSession({
        sessionId,
        title: `命令验证-${sessionId}`,
        conversationMode: mode,
      });
      for (let i = 1; i <= count; i++) {
        const runId = `${sessionId}-${i}`;
        database.store.beginRun({
          sessionId,
          runId,
          requestKey: runId,
          inputMessageId: `${runId}-input`,
          outputMessageId: `${runId}-output`,
          content: `原始问题-${i}`,
          conversationMode: mode,
        });
        database.store.finishRun({
          runId,
          revision: 1,
          content: `原始回答-${i}`,
          status: 'completed',
        });
      }
    }
  } finally {
    database.close();
  }
}

test(
  '斜杠命令桌面贯通：冻结锚点、幂等、手动压缩顺序、取消与重启不重放',
  { timeout: 180_000 },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'limea-conversation-commands-'));
    const requests: { text: string; body: { tools?: unknown[] }; summary: boolean }[] = [];
    let pauseSummary = false;
    const pending = new Set<ServerResponse>();
    const server = createServer(async (request, response) => {
      let text = '';
      for await (const chunk of request) text += chunk;
      const summary = text.includes('请将以下历史压缩成供后续对话继续使用的准确摘要');
      requests.push({ text, body: JSON.parse(text), summary });
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.flushHeaders();
      if ((summary && pauseSummary) || (!summary && text.includes('_HOLD_MAIN_'))) {
        pending.add(response);
        response.on('close', () => pending.delete(response));
        return;
      }
      response.end(
        protocolStream('chat-completions', {
          chunks: [summary ? '较早问答的常规摘要' : `模型回答-${requests.length}`],
        }),
      );
    });
    const environment: NodeJS.ProcessEnv = {
      ...process.env,
      LIMEA_DISABLE_SANDBOX_SETUP: '1',
      LIMEA_USER_DATA_DIR: directory,
      LIMEA_SKIP_FIRST_LAUNCH: '1',
    };
    delete environment.ELECTRON_RUN_AS_NODE;
    delete environment.ELECTRON_RENDERER_URL;
    let app: ElectronApplication | undefined;
    const errors: string[] = [];
    const launch = async () => {
      app = await electron.launch({
        executablePath: electronPath,
        args: [resolve('.')],
        env: environment,
      });
      const page = await app.firstWindow();
      page.setDefaultTimeout(20_000);
      page.on('pageerror', (error) => errors.push(error.message));
      await page.waitForFunction(
        async () => (await window.limea.getStartupState()).phase === 'shell-ready',
      );
      await page.waitForSelector('.cy-composer');
      await page.waitForFunction(async () => {
        try {
          await window.limea.listModelServices();
          return true;
        } catch {
          return false;
        }
      });
      return page;
    };
    const submit = (page: Page, input: SubmitConversationCommandInput) =>
      page.evaluate((value) => window.limea.submitConversationCommand(value), input);
    const settled = async (page: Page, requestKey: string) => {
      for (let attempt = 0; attempt < 200; attempt++) {
        const receipt = await page.evaluate(
          (key) => window.limea.getConversationCommand({ requestKey: key }),
          requestKey,
        );
        if (receipt && ['completed', 'failed', 'cancelled', 'interrupted'].includes(receipt.stage))
          return receipt;
        await page.waitForTimeout(100);
      }
      throw new Error(`命令未结束：${requestKey}`);
    };
    try {
      await seed(directory);
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      let page = await launch();
      const branchInput = {
        requestKey: 'pure-branch',
        sourceSessionId: 'source',
        command: 'branch',
        content: '',
      } as const;
      const branch = await submit(page, branchInput);
      assert.equal(branch.anchorMessageId, 'source-3-output');
      assert.equal(branch.throughSequence, 6);
      assert.equal(branch.stage, 'completed');
      assert.equal(branch.targetRunId, null);
      const duplicates = await Promise.all([submit(page, branchInput), submit(page, branchInput)]);
      assert.ok(duplicates.every((value) => value.targetSessionId === branch.targetSessionId));
      await assert.rejects(submit(page, { ...branchInput, content: 'different' }));
      const pureSide = await submit(page, {
        requestKey: 'pure-side',
        sourceSessionId: 'source',
        command: 'side-chat',
        content: '  ',
      });
      assert.equal(pureSide.anchorMessageId, 'source-3-output');
      assert.equal(pureSide.targetRunId, null);
      assert.equal(pureSide.stage, 'completed');
      for (const sourceSessionId of ['empty', 'missing', 'chat-mode']) {
        await assert.rejects(
          submit(page, {
            requestKey: `invalid-${sourceSessionId}`,
            sourceSessionId,
            command: 'side-chat',
            content: '',
          }),
        );
      }
      await assert.rejects(
        submit(page, {
          requestKey: 'unconfigured',
          sourceSessionId: 'source',
          command: 'compact',
          content: '',
        }),
      );
      assert.equal(requests.length, 0, '纯打开操作不调用模型');

      await page.evaluate(
        async (baseURL) => {
          const channel = (await window.limea.listModelServices())
            .flatMap((vendor) => vendor.channels)
            .find((entry) => entry.providerId === 'deepseek')!;
          await window.limea.saveModelPreferences({
            ...(await window.limea.getModelPreferences()),
            contextCompactionKeepTurns: 1,
          });
          await window.limea.saveModelSettings({
            name: '命令本地夹具',
            providerId: 'deepseek',
            protocol: 'chat-completions',
            defaultOfferingId: channel.defaultOfferingId,
            models: [
              { offeringId: channel.defaultOfferingId, settings: { maxOutputTokens: 8192 } },
            ],
            apiKey: 'local-commands-only',
            baseURL,
          });
        },
        `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
      );

      await submit(page, {
        requestKey: 'compact-body',
        sourceSessionId: 'source',
        command: 'compact',
        content: '_SEND_AFTER_COMPACT_',
      });
      const compacted = await settled(page, 'compact-body');
      assert.equal(compacted.stage, 'completed');
      assert.equal(compacted.bodyDispatched, true);
      assert.equal(compacted.compactionCompleted, true);
      assert.equal(requests.length, 2, '短历史只需一次常规摘要请求和一次回答请求');
      assert.equal(requests[0]!.summary, true);
      assert.equal(requests[0]!.body.tools, undefined);
      assert.match(requests[0]!.text, /约 1000 字/);
      assert.match(requests[0]!.text, /原始问题-1/);
      assert.doesNotMatch(requests[0]!.text, /原始问题-3|_SEND_AFTER_COMPACT_/);
      assert.equal(requests[1]!.summary, false);
      assert.match(requests[1]!.text, /较早问答的常规摘要/);
      assert.match(requests[1]!.text, /原始回答-3/);
      assert.doesNotMatch(requests[1]!.text, /原始问题-1|已发布历史归档入口/);
      assert.ok(requests.at(-1)!.text.includes('_SEND_AFTER_COMPACT_'));
      const totalAfterCompact = requests.length;
      const retried = await page.evaluate(() =>
        window.limea.retryConversationCommand({ requestKey: 'compact-body' }),
      );
      assert.equal(retried.targetRunId, compacted.targetRunId);
      assert.equal(requests.length, totalAfterCompact, '已派发正文的命令重试只返回原运行');

      await submit(page, {
        requestKey: 'compact-noop',
        sourceSessionId: 'single',
        command: 'compact',
        content: '',
      });
      const noop = await settled(page, 'compact-noop');
      assert.equal(noop.stage, 'completed');
      assert.equal(noop.bodyDispatched, false);
      assert.equal(requests.length, totalAfterCompact, '仅一轮历史时无需压缩，无普通回答请求');

      await submit(page, {
        requestKey: 'side-body',
        sourceSessionId: 'source',
        command: 'side-chat',
        content: '_SIDE_QUESTION_',
      });
      const side = await settled(page, 'side-body');
      assert.equal(side.targetSessionId, pureSide.targetSessionId, '同主会话复用侧聊');
      assert.notEqual(side.anchorMessageId, pureSide.anchorMessageId, '新请求选择最新模型回复');
      const sideRequest = requests.find((value) => value.text.includes('_SIDE_QUESTION_'))!;
      assert.equal(sideRequest.body.tools, undefined);
      assert.match(sideRequest.text, /用户选中的消息/);

      const runningMain = await page.evaluate(() =>
        window.limea.startRun({
          sessionId: 'source',
          requestKey: 'running-main',
          content: '_HOLD_MAIN_',
        }),
      );
      await assert.rejects(
        submit(page, {
          requestKey: 'compact-busy',
          sourceSessionId: 'source',
          command: 'compact',
          content: '',
        }),
      );
      await submit(page, {
        requestKey: 'branch-body',
        sourceSessionId: 'source',
        command: 'branch',
        content: '_BRANCH_QUESTION_',
      });
      const branchBody = await settled(page, 'branch-body');
      assert.equal(branchBody.stage, 'completed');
      assert.equal(
        branchBody.anchorMessageId,
        side.anchorMessageId,
        '主聊生成中使用此前已完成回复',
      );
      const branchRequest = requests.find((value) => value.text.includes('_BRANCH_QUESTION_'))!;
      assert.doesNotMatch(branchRequest.text, /_HOLD_MAIN_/, '分支不复制未完成主聊正文');
      const mainStillRunning = await page.evaluate(
        (sessionId) =>
          window.limea.openConversation({ sessionId, subscriptionId: 'command-test-main' }),
        'source',
      );
      assert.ok(mainStillRunning.activeRun?.runId === runningMain.run.runId, '分支运行不停止主聊');
      await page.evaluate(async (runId) => {
        await window.limea.closeConversation('command-test-main');
        await window.limea.cancelRun(runId);
      }, runningMain.run.runId);

      const pureCompactStart = requests.length;
      await submit(page, {
        requestKey: 'pure-compact',
        sourceSessionId: branch.targetSessionId,
        command: 'compact',
        content: '',
      });
      assert.equal((await settled(page, 'pure-compact')).stage, 'completed');
      assert.ok(requests.length > pureCompactStart);
      assert.ok(
        requests.slice(pureCompactStart).every((value) => value.summary),
        '纯压缩只发摘要请求',
      );

      pauseSummary = true;
      await submit(page, {
        requestKey: 'cancel-compact',
        sourceSessionId: 'cancel-source',
        command: 'compact',
        content: '_NEVER_DISPATCH_',
      });
      for (let i = 0; pending.size === 0; i++) {
        assert.ok(i < 150, '压缩请求应到达本地模型');
        await page.waitForTimeout(100);
      }
      await page.evaluate(() =>
        window.limea.cancelConversationCommand({ requestKey: 'cancel-compact' }),
      );
      const cancelled = await settled(page, 'cancel-compact');
      assert.equal(cancelled.bodyDispatched, false);
      assert.equal(cancelled.stage, 'cancelled');
      pauseSummary = false;
      for (const response of pending) response.destroy();
      pending.clear();
      const countBeforeContinue = requests.length;
      await page.evaluate(() =>
        window.limea.startRun({
          sessionId: 'cancel-source',
          requestKey: 'after-cancel',
          content: '_NEW_MESSAGE_',
        }),
      );
      await page.waitForFunction(async (sessionId) => {
        const messages = await window.limea.listMessages({ sessionId });
        return messages.items.some(
          (message) =>
            message.role === 'assistant' &&
            message.status === 'complete' &&
            message.content.startsWith('模型回答-'),
        );
      }, 'cancel-source');
      assert.ok(
        requests
          .slice(countBeforeContinue)
          .every((value) => !value.text.includes('_NEVER_DISPATCH_')),
        '未派发正文不进入下一轮历史或摘要',
      );

      const countBeforeRestart = requests.length;
      await app!.close();
      app = undefined;
      page = await launch();
      const recovered = await page.evaluate(() =>
        window.limea.listConversationCommands({ sourceSessionId: 'source' }),
      );
      assert.ok(
        recovered.some(
          (value) =>
            value.requestKey === 'pure-branch' && value.targetSessionId === branch.targetSessionId,
        ),
      );
      assert.ok(
        recovered.some((value) => value.requestKey === 'compact-body' && value.bodyDispatched),
      );
      await page.waitForTimeout(300);
      assert.equal(requests.length, countBeforeRestart, '重启仅恢复回执，不重放收费调用');
      assert.deepEqual(errors, []);
    } finally {
      for (const response of pending) response.destroy();
      await app?.close();
      server.closeAllConnections();
      server.close();
      assert.ok(
        resolve(directory).startsWith(resolve(tmpdir()) + '\\') ||
          resolve(directory).startsWith(resolve(tmpdir()) + '/'),
      );
      await rm(directory, { recursive: true, force: true });
    }
  },
);
