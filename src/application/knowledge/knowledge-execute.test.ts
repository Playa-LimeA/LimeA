import assert from 'node:assert/strict';
import { createWorkspacePaths } from '../../infrastructure/filesystem/workspace-paths.ts';
import { createKnowledgeSources } from '../../infrastructure/knowledge/knowledge-sources.ts';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test, { type TestContext } from 'node:test';
import { openDatabase } from '../../infrastructure/database/open-database.ts';
import { createKnowledgeTools } from '../../harness/tools/builtin/knowledge.ts';
import { dispatchTool } from '../../harness/tools/dispatcher.ts';
import type { RunRecord } from '../../harness/ports/run-store.ts';
import type { ChatMessagePart } from '../../shared/contracts/chat.ts';
import type {
  KnowledgeToolName,
  KnowledgeToolInput,
} from '../../shared/contracts/tools/knowledge.ts';
import { createToolPermissions } from '../conversations/tool-permissions.ts';
import type { ConversationStore } from '../ports/conversation-store.ts';
import type { KnowledgeStore } from '../ports/knowledge-store.ts';
import { createKnowledgeService } from './knowledge-service.ts';
import { createKnowledgeImporter } from './knowledge-import.ts';

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'limea-knowledge-actions-'));
  const db = await openDatabase({
    databasePath: join(dir, 'db.sqlite'),
    migrationsDirectory: resolve('src/infrastructure/database/migrations'),
  });
  t.after(async () => {
    db.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const store = db.store as unknown as KnowledgeStore & ConversationStore;
  const service = createKnowledgeService({
    store,
    importer: createKnowledgeImporter({ store, sources: createKnowledgeSources() }),
  });
  const signal = new AbortController().signal;
  const begin = (runId: string, sessionId = 'session') =>
    store.beginRun({
      runId,
      sessionId,
      createSession: true,
      permissionMode: 'full',
      requestKey: runId,
      inputMessageId: runId + '-in',
      outputMessageId: runId + '-out',
      content: '整理知识',
    });
  const run = await begin('first');
  const call = (
    name: KnowledgeToolName,
    input: unknown,
    owner: Pick<RunRecord, 'runId' | 'sessionId'> = run,
  ) =>
    service.execute(name, input as KnowledgeToolInput, {
      workspaceRoot: '',
      signal,
      sessionId: owner.sessionId,
      runId: owner.runId,
    });
  const { baseId } = await call('KnowledgeBase', {
    action: 'create',
    operationKey: 'base',
    name: '资料',
  });
  assert.ok(baseId);
  const newTask = async (key: string, owner = run) =>
    (await call('KnowledgeTask', { action: 'create', baseId, operationKey: key, goal: key }, owner))
      .taskId!;
  return { store, service, signal, begin, run, call, baseId, newTask };
}

test('任务领取核对旧运行、代次和输入修订，迟到的收尾只暂停尚属于它的任务', async (t) => {
  const { store, service, begin, run, call, baseId, newTask } = await fixture(t);
  const taskId = await newTask('claim');
  const staged = await call('KnowledgeWritePage', {
    action: 'stage',
    taskId,
    baseId,
    operationKey: 'old-draft',
    publish: false,
    candidates: [{ pageId: 'index', title: '目录', content: '旧草稿', links: ['index'] }],
  });
  const draft = {
    taskId,
    baseId,
    changeSetId: (staged.data as { changeSetId: string }).changeSetId,
  };
  const leftover = await newTask('leftover');
  const terminal = await newTask('terminal');
  const stopped = (await store.getKnowledgeTask(terminal))!;
  await store.updateKnowledgeTask({
    task: { ...stopped, status: 'cancelled' },
    expectedGeneration: stopped.generation,
    expectedInputRevision: stopped.inputRevision,
  });
  const original = (await store.getKnowledgeTask(taskId))!;
  const resume = { action: 'resume', baseId, taskId };
  await assert.rejects(
    call('KnowledgeTask', resume, { sessionId: run.sessionId, runId: 'second' }),
    { code: 'knowledge-task-busy' },
  );
  assert.deepEqual(await store.getKnowledgeTask(taskId), original);
  await store.finishRun({ runId: run.runId, status: 'completed', revision: 1, content: '完成' });
  const second = await begin('second');
  await call('KnowledgeTask', resume, second);
  await call('KnowledgeTask', resume, second);
  const owned = (await store.getKnowledgeTask(taskId))!;
  assert.equal(owned.generation, original.generation + 1);
  assert.deepEqual(owned.runIds, [run.runId, second.runId]);
  assert.equal(
    (await call('KnowledgeWritePage', { action: 'get', ...draft }, second)).content,
    '旧草稿',
  );
  await assert.rejects(
    call('KnowledgeWritePage', { action: 'publish', ...draft }, second),
    /代次或输入版本/,
  );
  assert.equal((await store.listKnowledgePages({ baseId })).items.length, 0);
  const oldUpdate = {
    task: { ...owned, status: 'paused' as const },
    expectedGeneration: original.generation,
    expectedInputRevision: owned.inputRevision,
  };
  for (const mismatch of [
    oldUpdate,
    {
      ...oldUpdate,
      expectedGeneration: owned.generation,
      expectedInputRevision: owned.inputRevision - 1,
    },
  ])
    await assert.rejects(async () => store.updateKnowledgeTask(mismatch), /代次或输入版本/);
  await service.finished(run);
  assert.deepEqual(await store.getKnowledgeTask(taskId), owned);
  assert.equal((await store.getKnowledgeTask(leftover))?.status, 'paused');
  assert.equal((await store.getKnowledgeTask(leftover))?.generation, 1);
  assert.equal((await store.getKnowledgeTask(terminal))?.status, 'cancelled');
});

test('真实调度拒绝只读绑定查看草稿，操作回查按会话与原输入核对且不创建回执', async (t) => {
  const { store, service, signal, begin, run, call, baseId, newTask } = await fixture(t);
  const definitions = createKnowledgeTools(service);
  const permissions = createToolPermissions(
    store,
    createWorkspacePaths(),
    undefined,
    undefined,
    undefined,
    undefined,
    service,
  );
  const taskId = await newTask('draft');
  const staged = await call('KnowledgeWritePage', {
    action: 'stage',
    baseId,
    taskId,
    operationKey: 'draft',
    publish: false,
    candidates: [
      { pageId: 'catalog', title: '目录', content: '草稿'.repeat(300), links: ['catalog'] },
    ],
  });
  const get = {
    action: 'get',
    taskId,
    baseId,
    changeSetId: (staged.data as { changeSetId: string }).changeSetId,
  };
  await call('KnowledgeTask', { action: 'pause', taskId, baseId });
  const parts: ChatMessagePart[] = [];
  async function dispatch(name: KnowledgeToolName, input: unknown) {
    const ordinal = parts.length,
      id = 'execution-' + ordinal;
    parts.push({
      kind: 'tool',
      partId: id,
      ordinal,
      text: '',
      state: 'streaming',
      startedAt: 1,
      endedAt: null,
      tool: {
        name,
        executionId: id,
        stepId: id,
        callId: id,
        status: 'input-streaming',
        inputText: '',
        startedAt: null,
        finishedAt: null,
      },
    });
    await store.beginModelStep({ runId: run.runId, stepId: id, ordinal });
    const record = await store.beginTool({
      name,
      executionId: id,
      runId: run.runId,
      stepId: id,
      callId: id,
      messageId: run.outputMessageId,
      partId: id,
      ordinal,
      revision: ordinal + 1,
      parts,
    });
    await store.finishModelStep(id);
    return dispatchTool({
      record,
      input,
      definition: definitions.find((d) => d.name === name)!,
      store,
      workspaceRoot: '',
      signal,
      context: { sessionId: run.sessionId },
      authorize: (rec, sig, pending) => permissions.authorize(run, rec, sig, pending),
      publish: () => {},
    });
  }
  await call('KnowledgeBase', { action: 'select', baseId, access: 'read' });
  const denied = await dispatch('KnowledgeWritePage', get);
  assert.equal(denied.status, 'failed');
  assert.equal(denied.errorCode, 'knowledge-access-denied');
  assert.equal((await call('KnowledgeWritePage', get)).content, '草稿'.repeat(300));
  await call('KnowledgeBase', { action: 'select', baseId, access: 'write' });
  assert.equal((await dispatch('KnowledgeWritePage', get)).status, 'succeeded');
  const operation = { target: 'operation', baseId, executionId: denied.executionId, maxBytes: 256 };
  let offset: number | null = 0,
    content = '';
  while (offset !== null) {
    const part = await call('KnowledgeRead', { ...operation, start: offset });
    assert.equal(part.receiptId, undefined);
    content += part.content;
    offset = (part.data as { nextStart: number | null }).nextStart;
  }
  const snapshot = JSON.parse(content);
  assert.equal(snapshot.status, 'failed');
  assert.equal(snapshot.errorCode, denied.errorCode);
  const other = await begin('outside', 'other-session');
  await call('KnowledgeBase', { action: 'select', baseId, access: 'read' }, other);
  const another = (
    await call('KnowledgeBase', { action: 'create', name: '独立库', operationKey: 'other' })
  ).baseId!;
  for (const [id, owner] of [
    [baseId, other],
    [another, run],
  ] as const)
    await assert.rejects(call('KnowledgeRead', { ...operation, baseId: id }, owner), {
      code: 'knowledge-access-denied',
    });
  const noBase = await dispatch('KnowledgeBase', { action: 'list' });
  assert.equal(noBase.status, 'succeeded');
  await assert.rejects(call('KnowledgeRead', { ...operation, executionId: noBase.executionId }), {
    code: 'knowledge-access-denied',
  });
  assert.equal((await store.listKnowledgeReceipts({ runId: run.runId })).items.length, 0);
});
