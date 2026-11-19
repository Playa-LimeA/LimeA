import assert from 'node:assert/strict';
import { createWorkspacePaths } from '../../infrastructure/filesystem/workspace-paths.ts';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import type { ModelDriver } from '../../harness/ports/model-driver.ts';
import type { ConversationStore } from '../ports/conversation-store.ts';
import type {
  ContextArchiveStore,
  ContextCompactionProgressStore,
} from '../ports/context-archive-store.ts';
import { openDatabase } from '../../infrastructure/database/open-database.ts';
import { createRunController } from '../../harness/core/run-controller.ts';
import { createContextArchiveTool } from '../../harness/tools/builtin/context-archive.ts';
import { createContextArchiveService } from './context-archive-service.ts';
import { createChatService } from './chat-service.ts';
import { createToolPermissions } from './tool-permissions.ts';

const preferences = {
  contextCompactionMode: 'index' as const,
  timeoutMs: 300000,
  retryCount: 0,
  contextCompactThresholdPercent: 10,
};

async function seed(
  store: ConversationStore,
  sessionId: string,
  ordinal: number,
  content: string,
  status: 'completed' | 'cancelled' | 'failed' = 'cancelled',
) {
  const runId = `${sessionId}-${ordinal}`;
  await store.beginRun({
    runId,
    sessionId,
    requestKey: runId,
    inputMessageId: `${runId}-input`,
    outputMessageId: `${runId}-output`,
    content,
  });

  await store.finishRun({ runId, revision: 1, content: `该轮保存的正文，状态为${status}`, status });
}

test(
  '真实会话交错压缩：中断原文独立归档，模型回查与学习模式不串台',
  { timeout: 30000 },
  async (t) => {
    const directory = await mkdtemp(join(tmpdir(), 'limea-context-archive-run-'));
    const database = await openDatabase({
      databasePath: join(directory, 'test.sqlite'),
      migrationsDirectory: resolve('src/infrastructure/database/migrations'),
    });
    const store = database.store as unknown as ConversationStore &
      ContextArchiveStore &
      ContextCompactionProgressStore;
    const calls = new Map<string, Parameters<ModelDriver['stream']>[0][]>();
    const completed = new Map<string, PromiseWithResolvers<void>>();
    const diagnostics: string[] = [];
    const permissions = createToolPermissions(store, createWorkspacePaths());
    const runs = createRunController({
      store,
      onDiagnostic(event, detail) {
        if (event === 'run.catch' || event === 'run.load-history-error') {
          const error = (detail as { error?: Error }).error;
          diagnostics.push(error?.stack ?? String(error));
        }
      },
      readModelPreferences: async () => preferences,
      tools: {
        store,
        definitions: [createContextArchiveTool(store)],
        authorize: (run, execution, signal, pending) =>
          permissions.authorize(run, execution, signal, pending),
      },
      emit(event) {
        if (event.type === 'run-finished') completed.get(event.sessionId)?.resolve();
      },
    });
    const archive = createContextArchiveService({ store });
    const chat = createChatService({
      conversations: store,
      runs,
      measureHistory: store.measureContextArchiveHistory,
      contextArchive: {
        ...archive,
        getHead: store.getContextArchiveHead,
      },
      // This deliberately hides original data from normal history projection. Archive input
      // must still come from durable records rather than this model-visible representation.
      projectToolHistory: async (_runId, messages) =>
        messages.map((message) =>
          message.role === 'user' && typeof message.content === 'string'
            ? {
                ...message,
                content: message.content.replace(
                  /(?:ALPHA|BETA)_SECRET/gu,
                  '[projected-history-reference]',
                ),
              }
            : message,
        ),
      createModelDriver(connection) {
        const owner = connection.offeringId;
        let step = 0;
        return {
          contextWindow: 8192,
          contextOutputReserve: 256,
          toolsSupported: true,
          async *stream(input) {
            calls.get(owner)!.push({ ...input, messages: structuredClone(input.messages) });
            if (input.contextSummary) {
              assert.equal(input.allowToolCalls, false);
              assert.equal(input.tools, undefined);
              yield {
                type: 'text-delta',
                delta: '已保存本会话的目标和中断事实；需要细节时核对来源。',
              };
              yield { type: 'finish', finishReason: 'stop' };
              return;
            }
            assert.ok(input.tools?.some((tool) => tool.name === 'ContextArchive'));
            const toolResults = input.messages.flatMap((message) =>
              message.role === 'tool' && Array.isArray(message.content) ? message.content : [],
            );
            if (step++ === 0) {
              yield {
                type: 'tool-call',
                id: `${owner}-search`,
                name: 'ContextArchive',
                input: { action: 'search', query: `${owner}_SECRET` },
              };
              yield { type: 'finish', toolCalls: true };
            } else if (step === 2) {
              const result = toolResults.at(-1);
              assert.ok(
                result?.type === 'tool-result' && result.output.type === 'text',
                JSON.stringify(result),
              );
              const parsed = JSON.parse(result.output.value);
              const source = parsed.data.items.find(
                (item: { kind: string }) => item.kind === 'source',
              );
              assert.ok(source, 'the actual source must remain searchable after compaction');
              yield {
                type: 'tool-call',
                id: `${owner}-read`,
                name: 'ContextArchive',
                input: { action: 'read', target: 'source', id: source.id },
              };
              yield { type: 'finish', toolCalls: true };
            } else {
              assert.match(JSON.stringify(toolResults), new RegExp(`${owner}_SECRET`));
              yield { type: 'text-delta', delta: '已按本会话原文核对。' };
              yield { type: 'finish', finishReason: 'stop' };
            }
          },
        };
      },
    });
    t.after(async () => {
      await chat.dispose();
      database.close();
      await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    });
    for (const sessionId of ['ALPHA', 'BETA']) {
      const mode = sessionId === 'ALPHA' ? 'chat' : 'learn';
      await store.createSession({ sessionId, title: sessionId, conversationMode: mode });
      calls.set(sessionId, []);
      completed.set(sessionId, Promise.withResolvers<void>());
      await seed(store, sessionId, 0, `${sessionId}_SECRET 原始记录。${'材料'.repeat(1600)}`);
      await seed(store, sessionId, 1, '最近的请求保持可见', 'failed');
    }
    const started = await Promise.all(
      ['ALPHA', 'BETA'].map((sessionId) =>
        chat.startRun(
          { sessionId, requestKey: 'compact-and-recall', content: '核对先前资料' },
          { offeringId: sessionId, apiKey: 'fixture-only' },
        ),
      ),
    );
    await Promise.all([...completed.values()].map((item) => item.promise));
    for (const [index, sessionId] of ['ALPHA', 'BETA'].entries()) {
      const run = await store.getRun(started[index]!.run.runId);
      assert.equal(run?.status, 'completed', JSON.stringify(run) + '\n' + diagnostics.join('\n'));
      const summaryCalls = calls.get(sessionId)!.filter((call) => call.contextSummary);
      assert.ok(summaryCalls.length > 1, 'archive persists multiple material and overview pages');
      assert.match(
        JSON.stringify(summaryCalls.map((call) => call.messages)),
        new RegExp(`${sessionId}_SECRET`),
      );
      assert.doesNotMatch(
        JSON.stringify(calls.get(sessionId)!.map((call) => call.messages)),
        new RegExp(`${sessionId === 'ALPHA' ? 'BETA' : 'ALPHA'}_SECRET`),
      );
      assert.equal((await store.getContextCompaction(sessionId))?.throughSequence, 2);
      assert.match(
        (await store.getMessage(`${sessionId}-0-input`))!.content,
        new RegExp(`${sessionId}_SECRET`),
      );
      assert.equal((await store.getMessage(`${sessionId}-0-output`))!.status, 'interrupted');
    }
    assert.deepEqual(
      database.store.listKnowledgeBases({}).items,
      [],
      'private archives never become ordinary libraries',
    );
  },
);

test('历史超过加载上限时先走数据库计量和归档，不载入原始大消息', { timeout: 30000 }, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-context-archive-preflight-'));
  const database = await openDatabase({
    databasePath: join(directory, 'test.sqlite'),
    migrationsDirectory: resolve('src/infrastructure/database/migrations'),
  });
  const store = database.store as unknown as ConversationStore &
    ContextArchiveStore &
    ContextCompactionProgressStore;
  const sessionId = 'large-history';
  await store.createSession({ sessionId, title: '大消息计量' });
  for (let i = 0; i < 10; i++) await seed(store, sessionId, i, 'x'.repeat(900000), 'completed');
  let compactions = 0;
  let fullOldReads = 0;
  const terminal = Promise.withResolvers<void>();
  const runs = createRunController({
    store,
    readModelPreferences: async () => preferences,
    emit(event) {
      if (event.type === 'run-finished') terminal.resolve();
    },
  });
  const chat = createChatService({
    conversations: {
      ...store,
      async getMessage(id) {
        if (id.startsWith('large-history-')) {
          fullOldReads++;
          throw new Error('preflight must not load full historical bodies');
        }
        return store.getMessage(id);
      },
    },
    runs,
    measureHistory: store.measureContextArchiveHistory,
    contextArchive: {
      getHead: async () => null,
      async compact(input) {
        compactions++;
        assert.equal(input.expectedThroughSequence, 0);
        assert.equal(input.throughSequence, 20);
        // Keep the real boundary transaction while isolating this routing regression
        // from model-call cost; the full archive pipeline is exercised above.
        await store.beginContextCompactionAttempt({
          runId: input.runId,
          sessionId,
          attemptId: 'routing-attempt',
          modelId: 'fixture',
        });
        await store.saveContextCompaction({
          runId: input.runId,
          sessionId,
          attemptId: 'routing-attempt',
          expectedThroughSequence: 0,
          throughSequence: 20,
          summary: '已归档大历史',
        });
        return {
          sessionId,
          jobId: 'routing',
          rootPageId: 'routing-root',
          throughSequence: 20,
          revision: 1,
          summary: '已归档大历史',
        };
      },
    },
    createModelDriver: () => ({
      contextWindow: 1000000,
      async *stream(input) {
        assert.match(JSON.stringify(input.messages), /已归档大历史/);
        yield { type: 'text-delta', delta: '继续完成。' };
        yield { type: 'finish', finishReason: 'stop' };
      },
    }),
  });
  t.after(async () => {
    await chat.dispose();
    database.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const started = await chat.startRun(
    { sessionId, requestKey: 'route', content: '继续' },
    { offeringId: 'fixture', apiKey: 'fixture-only' },
  );
  await terminal.promise;
  assert.equal((await store.getRun(started.run.runId))?.status, 'completed');
  assert.equal(compactions, 1);
  assert.equal(fullOldReads, 0);
});

test('小窗口可归档唯一已结束长组，当前输入保持完整且不进入归档', { timeout: 30000 }, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-context-archive-last-turn-'));
  const database = await openDatabase({
    databasePath: join(directory, 'test.sqlite'),
    migrationsDirectory: resolve('src/infrastructure/database/migrations'),
  });
  const store = database.store as unknown as ConversationStore &
    ContextArchiveStore &
    ContextCompactionProgressStore;
  const sessionId = 'single-ended-turn';
  const historicalInput = '前轮记录'.repeat(1200);
  const currentInput = 'CURRENT_INPUT_MUST_REMAIN_COMPLETE：继续核对，保留本条输入的全部内容。';
  const summaryRequests: Parameters<ModelDriver['stream']>[0][] = [];
  const mainRequests: Parameters<ModelDriver['stream']>[0][] = [];
  const terminal = Promise.withResolvers<void>();
  const runs = createRunController({
    store,
    readModelPreferences: async () => ({ ...preferences, contextCompactThresholdPercent: 80 }),
    emit(event) {
      if (event.type === 'run-finished') terminal.resolve();
    },
  });
  const archive = createContextArchiveService({ store });
  const chat = createChatService({
    conversations: store,
    runs,
    measureHistory: store.measureContextArchiveHistory,
    contextArchive: {
      ...archive,
      getHead: store.getContextArchiveHead,
    },
    createModelDriver: () => ({
      contextWindow: 2048,
      contextOutputReserve: 128,
      toolsSupported: false,
      async *stream(input) {
        if (input.contextSummary) {
          summaryRequests.push({ ...input, messages: structuredClone(input.messages) });
          assert.equal(input.allowToolCalls, false);
          assert.doesNotMatch(JSON.stringify(input.messages), /CURRENT_INPUT_MUST_REMAIN_COMPLETE/);
          yield { type: 'text-delta', delta: '已归档原有资料。' };
        } else {
          mainRequests.push({ ...input, messages: structuredClone(input.messages) });
          assert.equal(input.messages.at(-1)?.content, currentInput);
          assert.match(JSON.stringify(input.messages), /已发布历史归档入口/);
          assert.ok(!JSON.stringify(input.messages).includes(historicalInput));
          yield { type: 'text-delta', delta: '已保留当前请求并继续。' };
        }
        yield { type: 'finish', finishReason: 'stop' };
      },
    }),
  });
  t.after(async () => {
    await chat.dispose();
    database.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  await store.createSession({ sessionId, title: '唯一已结束长组' });
  await seed(store, sessionId, 0, historicalInput, 'completed');
  const started = await chat.startRun(
    { sessionId, requestKey: 'small-window-continue', content: currentInput },
    { offeringId: 'fixture', apiKey: 'fixture-only' },
  );
  await terminal.promise;
  const run = await store.getRun(started.run.runId);
  assert.equal(run?.status, 'completed', JSON.stringify(run));
  assert.ok(summaryRequests.length > 1, 'the real archive must produce material and root pages');
  assert.match(JSON.stringify(summaryRequests.map((request) => request.messages)), /前轮记录/);
  assert.equal(mainRequests.length, 1);
  assert.equal((await store.getContextCompaction(sessionId))?.throughSequence, 2);
  assert.equal((await store.getMessage(started.run.inputMessageId))?.content, currentInput);
  assert.equal((await store.getMessage(`${sessionId}-0-input`))?.content, historicalInput);
});
