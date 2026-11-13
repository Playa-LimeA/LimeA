import assert from 'node:assert/strict';
import { createWorkspacePaths } from '../../infrastructure/filesystem/workspace-paths.ts';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { openDatabase } from '../../infrastructure/database/open-database.ts';
import { createRunController } from '../../harness/core/run-controller.ts';
import type { RunEvent } from '../../harness/ports/run-events.ts';
import type { ModelDriver } from '../../harness/ports/model-driver.ts';
import type { ConversationStore } from '../ports/conversation-store.ts';
import { createToolPermissions } from '../conversations/tool-permissions.ts';
import { createConversationStream } from '../conversations/conversation-stream.ts';
import { createPluginSearchFixture } from '../../../tests/fixtures/plugin-search.ts';
import { createWebSearchTool } from '../../harness/tools/builtin/web-search.ts';
import { ConversationView } from '../../ui/default/features/chat/message-events.ts';
import type { ChatStreamFrame } from '../../shared/contracts/chat.ts';
import { retryModelStream } from '../../backend/models/retrying-model-driver.ts';
import { createChatService } from '../conversations/chat-service.ts';
import type { SearchPlan } from '../../shared/contracts/web-search.ts';

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'limea-search-run-'));
  const database = await openDatabase({
    databasePath: join(directory, 'state.sqlite'),
    migrationsDirectory: resolve('src/infrastructure/database/migrations'),
  });
  const store = new Proxy(database.store as unknown as ConversationStore, {
    get(target, key, receiver) {
      const value: unknown = Reflect.get(target, key, receiver);
      return typeof value === 'function'
        ? (...args: unknown[]) => Promise.resolve(Reflect.apply(value, target, args))
        : value;
    },
  });
  await store.registerWorkspace({
    workspaceId: 'workspace',
    root: directory,
    kind: 'project',
    selected: false,
  });
  return {
    directory,
    database,
    store,
    async close() {
      database.close();
      await rm(directory, { recursive: true, force: true });
    },
  };
}

test(
  'WebSearch 端到端保存两次结果；运行中降档只改变下一次搜索审批',
  { timeout: 10000 },
  async () => {
    const f = await fixture();
    const service = createPluginSearchFixture({
      store: {
        getPluginState: async () => f.database.store.getPluginState(),
        savePluginState: async (v) => f.database.store.savePluginState(v),
        getSearchState: async () => f.database.store.getSearchState(),
        saveSearchState: async (v) => f.database.store.saveSearchState(v),
      },
      dataDirectory: f.directory,
      resolveCredential: async () => 'test-key',
      http: () => ({
        async post() {
          return {
            code: 0,
            data: { results: [{ title: '来源', url: 'https://example.com/source' }] },
          };
        },
      }),
    });
    await service.initialize();
    await service.search.saveSource({
      providerId: 'limea.anysearch',
      endpoint: 'https://api.anysearch.com/',
      options: {},
      credential: 'encrypted-reference',
    });
    const permissions = createToolPermissions(f.store, createWorkspacePaths());
    const ended = Promise.withResolvers<RunEvent>();
    let steps = 0;
    let approvalCount = 0;
    const model: ModelDriver = {
      toolsSupported: true,
      searchPlan: service.search.externalPlan(),
      async *stream(input) {
        assert.ok(input.tools?.some((t) => t.name === 'WebSearch'));
        if (++steps <= 2) {
          if (steps === 2) await f.store.setPermission({ sessionId: 'session', mode: 'auto' });
          yield {
            type: 'tool-call',
            id: `call-${steps}`,
            name: 'WebSearch',
            input: { query: `query ${steps}` },
          };
          yield { type: 'finish', toolCalls: true };
        } else {
          yield { type: 'text-start', id: 'answer' };
          yield { type: 'text-delta', id: 'answer', delta: '已搜索' };
          yield { type: 'text-end', id: 'answer' };
          yield { type: 'finish' };
        }
      },
    };
    const runs = createRunController({
      store: f.store,
      emit(event) {
        if (event.type === 'run-finished' || event.type === 'run-unconfirmed') ended.resolve(event);
      },
      tools: {
        definitions: [createWebSearchTool(service.search)],
        store: f.store,
        async authorize(run, record, signal, onPending) {
          return permissions.authorize(run, record, signal, async () => {
            await onPending();
            const request = (await f.store.listApprovals(run.sessionId)).find(
              (a) => a.status === 'pending',
            );
            assert.ok(request);
            approvalCount++;
            await permissions.decide({ approvalId: request.request.approvalId, approved: true });
          });
        },
      },
    });
    try {
      const run = await runs.start({
        sessionId: 'session',
        requestKey: 'request',
        content: '搜索',
        modelRef: 'fake',
        model,
        workspaceId: 'workspace',
        workspaceRoot: f.directory,
        permissionMode: 'full',
        createSession: true,
        loadHistory: async () => [],
      });
      const terminal = await ended.promise;
      assert.equal(terminal.type, 'run-finished');
      assert.ok('status' in terminal);
      assert.equal(terminal.status, 'completed');
      const message = await f.store.getMessage(run.outputMessageId);
      assert.ok(message);
      const tools = message.parts.filter((p) => p.kind === 'tool');
      assert.equal(tools.length, 2);
      assert.ok(
        tools.every((p) => p.tool?.status === 'succeeded'),
        JSON.stringify(tools.map((p) => p.tool)),
      );
      assert.equal((await f.store.getRun(run.runId))?.searchPlan?.mode, 'external');
      assert.equal(approvalCount, 1);
      const result = await f.store.getToolExecution(tools[0]!.tool!.executionId);
      assert.equal(result?.result?.type, 'web-search');
      assert.equal(message.content, '已搜索');
    } finally {
      await runs.dispose();
      await service.dispose();
      await f.close();
    }
  },
);

test('原生引用与正文共用写入和界面投影，保留步骤与尝试归属', { timeout: 10000 }, async () => {
  const f = await fixture();
  const ended = Promise.withResolvers<RunEvent>();
  const frames: ChatStreamFrame[] = [];
  const stream = createConversationStream({ store: f.store, emit: (e) => frames.push(e) });
  let release!: () => void;
  const gate = new Promise<void>((done) => {
    release = done;
  });
  const model: ModelDriver = {
    supportsRequestRetry: true,
    toolsSupported: false,
    searchPlan: {
      mode: 'native',
      adapterId: 'test',
      modelId: 'test',
      protocol: 'responses',
      endpoint: 'https://example.com/',
      routingPolicyVersion: 1,
    },
    stream(input) {
      return retryModelStream({
        input,
        model: {
          modelId: 'test',
          modelName: 'Test',
          providerId: 'test',
          providerName: 'Test',
          protocol: 'responses',
        },
        secrets: [],
        async *runAttempt() {
          await gate;
          yield {
            type: 'native-search',
            observation: { type: 'activity', id: 'native-1', state: 'started' },
          };
          yield { type: 'text-start', id: 'answer' };
          yield { type: 'text-delta', id: 'answer', delta: '结果' };
          yield {
            type: 'native-search',
            observation: {
              type: 'source',
              id: 'source-1',
              title: '参考',
              url: 'https://example.com/source',
            },
          };
          yield { type: 'text-end', id: 'answer' };
          yield {
            type: 'native-search',
            observation: { type: 'activity', id: 'native-1', state: 'completed' },
          };
          yield { type: 'finish' };
        },
      });
    },
  };
  const runs = createRunController({
    store: f.store,
    attempts: f.store,
    emit(event) {
      stream.apply(event);
      if (event.type === 'run-finished' || event.type === 'run-unconfirmed') ended.resolve(event);
    },
  });
  try {
    const run = await runs.start({
      sessionId: 'session',
      requestKey: 'native',
      content: '搜索',
      modelRef: 'fake',
      model,
      workspaceId: 'workspace',
      workspaceRoot: f.directory,
      permissionMode: 'auto',
      createSession: true,
      loadHistory: async () => [],
    });
    const snapshot = await stream.open({ sessionId: 'session', subscriptionId: 'subscription' });
    const view = new ConversationView(snapshot);
    await view.initialize();
    release();
    const terminal = await ended.promise;
    assert.ok('status' in terminal);
    assert.equal(terminal.status, 'completed');
    await new Promise((done) => setTimeout(done, 25));
    for (const frame of frames) await view.apply(frame);
    const persisted = await f.store.getMessage(run.outputMessageId);
    assert.ok(persisted);
    assert.equal(persisted.content, '结果');
    assert.equal(persisted.parts.filter((p) => p.kind === 'tool').length, 0);
    const source = persisted.parts.find((p) => p.kind === 'search' && p.text.includes('source-1'));
    assert.ok(source);
    const payload = JSON.parse(source.text) as { stepId: string; attemptId: string };
    assert.ok(payload.stepId);
    assert.ok(payload.attemptId);
    assert.deepEqual(
      view.getMessages().find((m) => m.messageId === run.outputMessageId)?.parts,
      persisted.parts,
    );
    view.close();
    const nextEnded = Promise.withResolvers<RunEvent>();
    const nextRuns = createRunController({
      store: f.store,
      emit(event) {
        if (event.type === 'run-finished' || event.type === 'run-unconfirmed')
          nextEnded.resolve(event);
      },
    });
    const chat = createChatService({
      conversations: f.store,
      runs: nextRuns,
      createModelDriver: () => ({
        async *stream(input) {
          assert.ok(JSON.stringify(input.messages).includes('https://example.com/source'));
          assert.equal(
            input.messages.some((m) => m.role === 'tool'),
            false,
          );
          yield { type: 'text-start', id: 'followup' };
          yield { type: 'text-delta', id: 'followup', delta: '来源已保留' };
          yield { type: 'text-end', id: 'followup' };
          yield { type: 'finish' };
        },
      }),
    });
    try {
      await chat.startRun(
        { sessionId: 'session', requestKey: 'followup', content: '来源是什么' },
        { offeringId: 'fake', apiKey: 'unused-key' },
      );
      const next = await nextEnded.promise;
      assert.ok('status' in next);
      assert.equal(next.status, 'completed');
    } finally {
      await chat.dispose();
      await nextRuns.dispose();
    }
  } finally {
    release();
    await runs.dispose();
    await stream.dispose();
    await f.close();
  }
});

test(
  '接纳后准备角色模型仍使用已保存搜索计划，不重读变化后的全局配置',
  { timeout: 10000 },
  async () => {
    const f = await fixture();
    const before: SearchPlan = {
      mode: 'disabled',
      reason: 'before-admission',
      routingPolicyVersion: 1,
    };
    const after: SearchPlan = {
      mode: 'disabled',
      reason: 'after-admission',
      routingPolicyVersion: 1,
    };
    let globalPlan = before;
    const selected: SearchPlan[] = [];
    const ended = Promise.withResolvers<RunEvent>();
    const runs = createRunController({
      store: {
        ...f.store,
        async beginRun(input) {
          const record = await f.store.beginRun(input);
          globalPlan = after;
          return record;
        },
      },
      emit: (event) => {
        if (event.type === 'run-finished' || event.type === 'run-unconfirmed') ended.resolve(event);
      },
    });
    const chat = createChatService({
      conversations: f.store,
      runs,
      characterSnapshots: true,
      createModelDriver: (_connection, _reasoning, _profile, _shell, runId, admitted) => {
        const plan = admitted ?? globalPlan;
        if (runId) selected.push(plan);
        return {
          searchPlan: plan,
          async *stream() {
            yield { type: 'text-start', id: 'result' };
            yield { type: 'text-delta', id: 'result', delta: '完成' };
            yield { type: 'text-end', id: 'result' };
            yield { type: 'finish' };
          },
        };
      },
    });
    try {
      const result = await chat.startRun(
        { sessionId: null, requestKey: 'character-search-snapshot', content: '你好' },
        { offeringId: 'fake', apiKey: 'unused-key' },
      );
      const terminal = await ended.promise;
      assert.ok('status' in terminal);
      assert.equal(terminal.status, 'completed');
      assert.deepEqual(selected, [before]);
      assert.deepEqual(globalPlan, after);
      assert.deepEqual((await f.store.getRun(result.run.runId))?.searchPlan, before);
    } finally {
      await chat.dispose();
      await runs.dispose();
      await f.close();
    }
  },
);
