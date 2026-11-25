import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { BLANK_CHARACTER_ID } from '../../shared/contracts/character-library.ts';
import { sessionIdForRequest } from '../../application/conversations/request-session-id.ts';
import { teamDirectSessionId } from '../../application/conversations/team-direct-session.ts';
import { summarizeTodos } from '../../shared/contracts/tools/todo.ts';
import { createRunController } from '../../harness/core/run-controller.ts';
import type { RunStore } from '../../harness/ports/run-store.ts';
import type { ModelDriver } from '../../harness/ports/model-driver.ts';
import { createMemoryWriteTools } from '../../application/memory/memory-tools.ts';
import { createMemoryContext } from '../../application/memory/memory-context.ts';
import type { MemoryStore } from '../../application/ports/memory-store.ts';
import type { ToolStore } from '../../harness/ports/tool-store.ts';
import type { BeginRun } from '../../harness/ports/run-store.ts';
import { teamNoticeInputId } from '../../shared/contracts/team-notice.ts';
import type { MemoryWriteInput, MemoryWriteTool } from '../../shared/contracts/tools/memory.ts';
import { loadMigrations, migrateDatabase } from './migrations.ts';
import { createRepositories } from './repositories.ts';

const migrations = loadMigrations(resolve('src/infrastructure/database/migrations'));
const migrate = (db: DatabaseSync, history = migrations) =>
  migrateDatabase(
    db,
    history,
    () => {},
    async () => {},
  );

function fixture(db: DatabaseSync) {
  const store = createRepositories(db);
  const begin = (content: string, overrides: Partial<BeginRun> = {}) => {
    const sessionId = overrides.sessionId ?? randomUUID();
    const mode = overrides.conversationMode ?? 'work';
    if (!overrides.createSession && !store.getSession(sessionId))
      store.createSession({ sessionId, conversationMode: mode, title: 'memory tool' });
    return store.beginRun({
      sessionId,
      conversationMode: mode,
      runId: randomUUID(),
      requestKey: randomUUID(),
      inputMessageId: randomUUID(),
      outputMessageId: randomUUID(),
      content,
      ...overrides,
    });
  };
  const beginCall = (
    run: ReturnType<typeof begin>,
    name: MemoryWriteTool | 'Todo',
    input: MemoryWriteInput | { items: [] },
  ) => {
    const stepId = randomUUID();
    const executionId = randomUUID();
    store.beginModelStep({ runId: run.runId, stepId, ordinal: 0 });
    store.beginTool({
      executionId,
      runId: run.runId,
      stepId,
      callId: randomUUID(),
      messageId: run.outputMessageId,
      partId: randomUUID(),
      name,
      ordinal: 0,
      parts: [],
      revision: 1,
    });
    store.finishModelStep(stepId);
    store.queueTool({ executionId, input });
    assert.equal(store.claimTool(executionId).claimed, true);
    return { executionId, stepId };
  };
  const setEnabled = (enabled: boolean) =>
    store.updateMemorySettings({
      requestKey: randomUUID(),
      expectedRevision: store.getMemorySettings().revision,
      enabled,
      profileEnabled: true,
      workspaceEnabled: true,
      characterEnabled: true,
      pluginsEnabled: false,
      modelSelection: { profileId: 'test', offeringId: 'test-model' },
      fingerprint: 'a'.repeat(64),
    });
  return { store, begin, beginCall, setEnabled };
}

test('Remember and UpdateMemory use the same locked global entry, with durable responses and version checks', async (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  await migrate(db);
  const { store, begin, beginCall, setEnabled } = fixture(db);
  setEnabled(true);
  const earlier = begin('普通对话中提到长期偏好');
  store.finishRun({ runId: earlier.runId, revision: 1, content: '收到', status: 'completed' });
  const create = begin('记住，汇报先说结论', { conversationMode: 'learn' });
  assert.equal(store.getMemoryWriteTool(create.runId), 'Remember');
  const added = beginCall(create, 'Remember', { text: '汇报先说结论' });
  const saved = store.executeMemoryWrite({ executionId: added.executionId });
  assert.equal(saved.status, 'saved');
  assert.ok('entryId' in saved);
  assert.deepEqual(store.getToolExecution(added.executionId)?.result, saved);
  assert.deepEqual(store.executeMemoryWrite({ executionId: added.executionId }), saved);
  assert.equal(
    db.prepare("SELECT count(*) AS n FROM memory_sources WHERE state='pending'").get()?.['n'],
    1,
  );
  const duplicate = begin('Remember: 汇报先说结论', { conversationMode: 'chat' });
  const duplicateCall = beginCall(duplicate, 'Remember', { text: '汇报先说结论' });
  assert.deepEqual(store.executeMemoryWrite(duplicateCall), { ...saved, status: 'unchanged' });
  const teamSession = 'team-dm-test';
  const update = begin('把刚才那条记忆改成，汇报先说风险', {
    sessionId: teamSession,
    conversationMode: 'chat',
  });
  assert.equal(store.getMemoryWriteTool(update.runId), 'UpdateMemory');
  assert.deepEqual(store.getMemorySnapshot({ runId: update.runId }).buckets, []);
  const before = store.getMemorySnapshot({ runId: update.runId, teamProfileOnly: true }).buckets;
  assert.equal(before.length, 1);
  assert.equal(before[0]?.entries[0]?.locked, true);
  const input = { entryId: saved.entryId, revision: saved.revision, text: '汇报先说风险' };
  const rejected = beginCall(update, 'UpdateMemory', input);
  const projection = { entries: [{ entryId: input.entryId, revision: input.revision }] };
  const tools = createMemoryWriteTools(store as unknown as MemoryStore & ToolStore);
  const tool = tools.definitions.find((definition) => definition.name === 'UpdateMemory')!;
  tools.acceptContext(update.runId, rejected.stepId, {
    snapshotId: 'rejected',
    omitted: ['context-budget-rejected'],
    details: { buckets: [projection] },
  });
  assert.equal(
    (
      (await tool.execute(input, {
        ...rejected,
        runId: update.runId,
        workspaceRoot: '',
        signal: new AbortController().signal,
      })) as { status: string }
    ).status,
    'target-unavailable',
  );

  const next = begin('把刚才那条偏好改成，汇报先说风险', { conversationMode: 'chat' });
  const changed = beginCall(next, 'UpdateMemory', input);
  const executor = createMemoryWriteTools({
    async executeMemoryWrite(params) {
      store.executeMemoryWrite(params);
      throw new Error('simulated response loss after commit');
    },
    async getToolExecution(id) {
      return store.getToolExecution(id);
    },
  });
  executor.acceptContext(next.runId, changed.stepId, {
    snapshotId: 'used',
    omitted: [],
    details: { buckets: [projection] },
  });
  assert.deepEqual(
    await executor.definitions[1]!.execute(input, {
      ...changed,
      runId: next.runId,
      workspaceRoot: '',
      signal: new AbortController().signal,
    }),
    { ...saved, revision: 2 },
  );

  const stale = begin('修改偏好为，汇报先说风险');
  const staleCall = beginCall(stale, 'UpdateMemory', input);
  assert.equal(
    store.executeMemoryWrite({
      ...staleCall,
      targetInStep: { ...projection.entries[0]!, stepId: staleCall.stepId },
    }).status,
    'conflict',
  );
  const read = createMemoryContext({ store: store as unknown as MemoryStore });
  const context = await read(
    update,
    'read',
  )({
    messages: [],
    tools: [],
    instructions: '',
    profileInstruction: '',
    contextWindow: 8192,
    outputReserve: 256,
    signal: new AbortController().signal,
    estimate: async () => 100,
  });
  assert.match(context.instructionSuffix, /汇报先说风险/u);
  assert.doesNotMatch(context.instructionSuffix, /汇报先说结论/u);
  assert.equal(
    db.prepare("SELECT count(*) AS n FROM memory_entries WHERE state='active'").get()?.['n'],
    1,
  );
});

test('explicit tool admission excludes disabled settings, quotes, Team wakeups and originated Work runs', async (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  await migrate(db);
  const { store, begin, beginCall, setEnabled } = fixture(db);
  const unavailable = begin('记住，中文优先');
  assert.equal(store.getMemoryWriteTool(unavailable.runId), null);
  setEnabled(true);
  const blocked = [
    begin('文档里写道「记住，中文优先」'),
    begin('把按钮改成圆形'),
    begin('记住，中文优先', { origin: 'automation' }),
    begin('把按钮改成记忆设置'),
    begin('记住，中文优先', { origin: 'plugin' }),
    begin('记住，中文优先', {
      conversationMode: 'chat',
      sessionId: 'team-dm-notice',
      requestKey: randomUUID(),
      inputMessageId: teamNoticeInputId('send'),
    }),
  ];
  for (const run of blocked) {
    assert.equal(store.getMemoryWriteTool(run.runId), null);
    const call = beginCall(run, 'Remember', { text: '中文优先' });
    assert.equal(store.executeMemoryWrite(call).status, 'not-authorized');
  }
  const run = begin('记住，中文优先');
  assert.equal(store.getMemoryWriteTool(run.runId), 'Remember');
  const mismatched = beginCall(run, 'Remember', { text: '英文优先' });
  assert.equal(store.executeMemoryWrite(mismatched).status, 'not-authorized');
  const steeredRun = begin('记住，中文优先');
  const steeredCall = beginCall(steeredRun, 'Remember', { text: '中文优先' });
  const steer = store.sessionInputAction({
    action: 'enqueue',
    sessionId: steeredRun.sessionId,
    requestKey: randomUUID(),
    content: '别存了',
  });
  const queued = steer.queue.items.find((item) => item.inputId === steer.inputId)!;
  assert.equal(
    store.sessionInputAction({
      action: 'steer',
      sessionId: steeredRun.sessionId,
      inputId: queued.inputId,
      version: queued.version,
      runId: steeredRun.runId,
    }).outcome,
    'ok',
  );
  assert.equal(store.getMemoryWriteTool(steeredRun.runId), null);
  assert.equal(store.executeMemoryWrite(steeredCall).status, 'not-authorized');
  assert.equal(db.prepare('SELECT count(*) AS n FROM memory_entries').get()?.['n'], 0);
});

test('tool-name migration preserves an existing execution, then accepts the new tools', async (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  await migrate(
    db,
    migrations.filter((migration) => migration.id < '0100_conversation_memory_tools'),
  );
  const original = fixture(db);
  const oldRun = original.begin('prev', { origin: 'automation' });
  const old = original.beginCall(oldRun, 'Todo', { items: [] });
  original.store.finishTool({
    executionId: old.executionId,
    status: 'succeeded',
    result: { type: 'todo', items: [], summary: summarizeTodos([]) },
  });
  const before = original.store.getToolExecution(old.executionId);
  await migrate(db);
  const current = fixture(db);
  assert.deepEqual(current.store.getToolExecution(old.executionId), before);
  assert.equal(
    db.prepare('SELECT origin FROM run_origins WHERE run_id=?').get(oldRun.runId)?.['origin'],
    'automation',
  );
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  current.setEnabled(true);
  const run = current.begin('记住，回复简洁');
  const call = current.beginCall(run, 'Remember', { text: '回复简洁' });
  assert.equal(current.store.executeMemoryWrite(call).status, 'saved');
});

test('the first Work run created by a Team dispatch cannot write preferences', async (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  await migrate(db);
  const { store, begin, beginCall, setEnabled } = fixture(db);
  setEnabled(true);
  store.initializeCharacterLibrary(
    [BLANK_CHARACTER_ID, 'member-a'].map((characterId) => ({
      summary: {
        characterId,
        revision: 1,
        name: characterId,
        description: '',
        version: '1',
        avatar: null,
        cover: null,
        builtin: false,
      },
      runtime: { soul: '', worldbook: [] },
      archive: new Uint8Array(),
    })),
  );
  store.teamRoster({ op: 'initialize', memberIds: ['member-a'], assistantMemberId: null });
  const workspaceId = 'test-project';
  const workspaceRoot = 'E:/team-memory-tool-test';
  store.registerWorkspace(
    { workspaceId, root: workspaceRoot, kind: 'project', selected: true },
    'work',
  );
  const source = begin('请交办', {
    sessionId: teamDirectSessionId('member-a'),
    createSession: true,
    characterId: 'member-a',
    conversationMode: 'chat',
    teamWorkSelection: { workspaceId },
  });
  const instructions = '记住，中文优先';
  const dispatch = { title: 'delegation', instructions };
  const stepId = randomUUID();
  const executionId = randomUUID();
  store.beginModelStep({ runId: source.runId, stepId, ordinal: 0 });
  store.beginTool({
    runId: source.runId,
    messageId: source.outputMessageId,
    stepId,
    executionId,
    callId: executionId,
    partId: executionId,
    ordinal: 0,
    name: 'TeamWorkDispatch',
    parts: [],
    revision: 1,
  });
  store.finishModelStep(stepId);
  store.queueTool({ executionId, input: dispatch });
  assert.equal(store.claimTool(executionId).claimed, true);
  const model = { profileId: 'test', offeringId: 'test-model' };
  const task = store.registerTeamWork(executionId, dispatch, model);
  const work = store.beginRun({
    runId: randomUUID(),
    inputMessageId: randomUUID(),
    outputMessageId: randomUUID(),
    requestKey: task.requestKey,
    sessionId: sessionIdForRequest(task.requestKey),
    teamWorkTaskId: task.taskId,
    workspaceId,
    workspaceRoot,
    createSession: true,
    conversationMode: 'work',
    permissionMode: task.permissionMode,
    modelRef: model.offeringId,
    content: instructions,
  });
  assert.equal(store.getMemoryWriteTool(work.runId), null);
  const attempt = beginCall(work, 'Remember', { text: '中文优先' });
  assert.equal(store.executeMemoryWrite(attempt).status, 'not-authorized');
});

test(
  'the ordinary and Team run controllers pass real tool receipts back to the next model step',
  { timeout: 10000 },
  async (t) => {
    const db = new DatabaseSync(':memory:');
    await migrate(db);
    const { store: raw, setEnabled } = fixture(db);
    setEnabled(true);
    const store = raw as unknown as MemoryStore & ToolStore & RunStore;
    const memory = createMemoryWriteTools(store);
    const prepareModelContext = createMemoryContext({ store });
    let finished = Promise.withResolvers<void>();
    const diagnostics: unknown[] = [];
    const runs = createRunController({
      store,
      prepareModelContext,
      onModelContextPrepared: (run, stepId, receipt) =>
        memory.acceptContext(run.runId, stepId, receipt),
      tools: {
        store,
        definitions: memory.definitions,
        memoryWriteTool: async (run) => store.getMemoryWriteTool(run.runId),
        finished: async (run) => memory.finished(run.runId),
        authorize: async (_run, _tool, signal) => ({ workspaceRoot: '', signal }),
      },
      emit(event) {
        if (event.type === 'run-finished') finished.resolve();
      },
      onDiagnostic(event, detail) {
        if (event === 'run.catch' || event === 'run.load-history-error') diagnostics.push(detail);
      },
    });
    t.after(async () => {
      await runs.dispose();
      db.close();
    });
    let receipt: { entryId: string; revision: number } | undefined;
    const send = async (
      mode: 'work' | 'chat',
      isTeam: boolean,
      content: string,
      name: MemoryWriteTool,
      text: string,
    ) => {
      let step = 0;
      const model: ModelDriver = {
        toolsSupported: true,
        contextWindow: 8192,
        async *stream(input) {
          const prepared = await input.prepareContext!({
            messages: input.messages,
            instructions: '',
            profileInstruction: '',
            tools: input.tools ?? [],
            contextWindow: 8192,
            outputReserve: 256,
            signal: input.signal,
            estimate: async () => 100,
          });
          input.onContextPrepared?.({ messages: input.messages, receipt: prepared.receipt });
          assert.deepEqual(
            input.tools?.map((tool) => tool.name),
            [name],
          );
          if (step++ === 0) {
            if (isTeam) assert.match(prepared.instructionSuffix, /汇报先说结论/u);
            yield {
              type: 'tool-call',
              id: 'memory-write',
              name,
              input: {
                text,
                ...(name === 'UpdateMemory' ? receipt : {}),
              },
            };
            yield { type: 'finish', toolCalls: true };
            return;
          }
          const result = input.messages
            .flatMap((message) => (message.role === 'tool' ? message.content : []))
            .at(-1);
          assert.ok(result?.type === 'tool-result' && result.output.type === 'text');
          const saved = JSON.parse(result.output.value);
          assert.equal(saved.status, 'saved');
          receipt = { entryId: saved.entryId, revision: saved.revision };
          assert.ok(prepared.instructionSuffix.includes(text));
          yield { type: 'text-delta', delta: '已保存' };
          yield { type: 'finish', finishReason: 'stop' };
        },
      };
      finished = Promise.withResolvers<void>();
      const sessionId = isTeam ? 'team-dm-controller' : 'work-controller';
      const run = await runs.start({
        sessionId,
        requestKey: randomUUID(),
        title: 'memory controller',
        conversationMode: mode,
        modelRef: 'test-model',
        content,
        model,
        createSession: true,
        loadHistory: async () => [],
      });
      await finished.promise;
      assert.equal(raw.getRun(run.runId)?.status, 'completed', JSON.stringify(diagnostics));
      assert.equal(step, 2);
    };
    await send('work', false, '记住，汇报先说结论', 'Remember', '汇报先说结论');
    await send('chat', true, '把汇报偏好改成，汇报先说风险', 'UpdateMemory', '汇报先说风险');
    assert.equal(receipt?.revision, 2);
  },
);
