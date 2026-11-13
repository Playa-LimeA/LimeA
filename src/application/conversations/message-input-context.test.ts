import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test, { type TestContext } from 'node:test';
import { createRunController } from '../../harness/core/run-controller.ts';
import type { ModelDriver } from '../../harness/ports/model-driver.ts';
import { openDatabase } from '../../infrastructure/database/open-database.ts';
import {
  messageInputContextSchema,
  inputContextOffset,
  trimInputContext,
  type MessageInputContext,
} from '../../shared/contracts/message-input-context.ts';
import type { StartChatRunInput } from '../../shared/contracts/chat.ts';
import type { ConversationStore } from '../ports/conversation-store.ts';
import type { KnowledgeStore } from '../ports/knowledge-store.ts';
import { createChatService } from './chat-service.ts';

const context: MessageInputContext = {
  type: 'knowledge',
  version: 1,
  action: 'import',
  baseId: 'base_target',
  baseName: '项目资料',
  path: 'E:\\资料\\设计.md',
  textOffset: 4,
};
const input = {
  sessionId: 'session',
  requestKey: 'import',
  content: '归纳重点并保留来源。',
  inputContext: context,
};
const connection = { offeringId: 'fixture', apiKey: 'local' };

test('行内任务位置兼容旧消息、空白清理与 Unicode 代理对边界', () => {
  assert.equal(inputContextOffset('正文', { ...context, textOffset: undefined }), 0);
  assert.equal(inputContextOffset('正文', { ...context, textOffset: 100 }), 2);
  assert.equal(inputContextOffset('a😀b', { ...context, textOffset: 2 }), 1);
  assert.equal(trimInputContext('  a😀b  ', { ...context, textOffset: 5 }).textOffset, 3);
  assert.equal(trimInputContext('  正文  ', { ...context, textOffset: 6 }).textOffset, 2);
});

async function fixture(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'limea-input-context-'));
  const options = {
    databasePath: join(directory, 'test.sqlite'),
    migrationsDirectory: resolve('src/infrastructure/database/migrations'),
  };
  let database = await openDatabase(options);
  const chats: ReturnType<typeof createChatService>[] = [];
  t.after(async () => {
    for (const chat of chats) await chat.dispose();
    database.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 5 });
  });
  const store = () => database.store as unknown as ConversationStore & KnowledgeStore;
  await store().createSession({ sessionId: 'session', title: '任务上下文' });
  database.store.setSessionWorkspace({ sessionId: 'session', workspaceRoot: directory });
  await store().saveKnowledgeBase({
    base: {
      baseId: context.baseId,
      name: context.baseName,
      purpose: '',
      language: 'zh-CN',
      status: 'active',
      revision: 1,
      createdAt: 1,
      updatedAt: 1,
    },
    expectedRevision: null,
  });
  function client() {
    let done = Promise.withResolvers<void>();
    const requests: Parameters<ModelDriver['stream']>[0]['messages'][] = [];
    const runs = createRunController({
      store: store(),
      emit(event) {
        if (event.type === 'run-finished') done.resolve();
      },
    });
    const chat = createChatService({
      conversations: store(),
      runs,
      createModelDriver: () => ({
        contextWindow: 32_768,
        async *stream(request) {
          requests.push(structuredClone(request.messages));
          yield { type: 'text-delta', delta: '已收到整理要求' };
          yield { type: 'finish', finishReason: 'stop' };
        },
      }),
    });
    chats.push(chat);
    return {
      chat,
      requests,
      async send(request: StartChatRunInput) {
        done = Promise.withResolvers<void>();
        const reply = await chat.startRun(request, connection);
        await done.promise;
        return reply;
      },
    };
  }
  return {
    store,
    client,
    raw: () => database.store,
    async reopen() {
      for (const chat of chats) await chat.dispose();
      chats.length = 0;
      database.close();
      database = await openDatabase(options);
    },
  };
}

test(
  '任务上下文分离正文，首轮、重启历史和会话分支保留同一目标且不自动授权',
  { timeout: 20_000 },
  async (t) => {
    const f = await fixture(t);
    const first = f.client();
    const { run } = await first.send(input);
    const message = (await f.store().getMessage(run.inputMessageId))!;
    assert.equal(message.content, input.content);
    assert.deepEqual(message.inputContext, context);
    assert.ok(message.contentLength > message.content.length, '历史预算必须包含任务信息');
    assert.match(JSON.stringify(first.requests[0]), /base_target/);
    assert.match(JSON.stringify(first.requests[0]), /设计.md/);
    assert.equal(
      await f.store().getKnowledgeBinding({ sessionId: 'session', baseId: context.baseId }),
      null,
    );
    assert.equal(
      (await f.store().listKnowledgeSources({ baseId: context.baseId })).items.length,
      0,
    );
    const source = f
      .raw()
      .readSideChatSource({
        parentSessionId: 'session',
        afterSequence: 0,
        throughSequence: 2,
        limit: 10,
      })
      .find((row) => row.role === 'user');
    assert.deepEqual(source?.inputContext, context, '侧聊引用保留主聊目标，但不会开启任务权限');
    f.raw().createConversationBranch({
      sessionId: 'session',
      messageId: run.outputMessageId,
      branchSessionId: 'branch',
      title: '分支',
    });
    const copied = f
      .raw()
      .listMessages({ sessionId: 'branch', limit: 20 })
      .items.find((row) => row.role === 'user')!;
    assert.deepEqual(f.raw().getMessage(copied.messageId)?.inputContext, context);
    await f.reopen();
    assert.deepEqual((await f.store().getMessage(run.inputMessageId))?.inputContext, context);
    const next = f.client();
    await next.send({ sessionId: 'session', requestKey: 'follow-up', content: '继续讨论' });
    const past = next.requests[0].filter((row) => row.role === 'user');
    assert.match(JSON.stringify(past[0]), /base_target/);
    assert.match(JSON.stringify(past[0]), /归纳重点并保留来源/);
    assert.doesNotMatch(JSON.stringify(past.at(-1)), /base_target/);
    const archiveRun = f.raw().beginRun({
      sessionId: 'session',
      runId: 'archive',
      requestKey: 'archive',
      inputMessageId: 'archive-in',
      outputMessageId: 'archive-out',
      content: '归档',
    });
    let job = f.raw().prepareContextArchive({
      runId: archiveRun.runId,
      throughSequence: 2,
      expectedThroughSequence: 0,
      ruleVersion: 'test-v1',
    });
    while (job.status === 'freezing')
      job = f.raw().freezeContextArchive({
        runId: archiveRun.runId,
        jobId: job.jobId,
        generation: job.generation,
      });
    const chunks = f.raw().listContextArchiveChunks({
      runId: archiveRun.runId,
      jobId: job.jobId,
      generation: job.generation,
      limit: 32,
    }).items;
    assert.ok(
      chunks.some(
        (chunk) => chunk.text.includes('base_target') && chunk.text.includes('inputContext'),
      ),
      '归档不能丢失任务目标',
    );
  },
);

test(
  '重复请求核对目标，已受理回执不受知识库后来停用影响，新消息原子拒绝',
  { timeout: 20_000 },
  async (t) => {
    const f = await fixture(t);
    const c = f.client();
    const first = await c.send(input);
    const base = (await f.store().getKnowledgeBase(context.baseId))!;
    await f.store().saveKnowledgeBase({
      base: { ...base, status: 'disabled', revision: 2 },
      expectedRevision: 1,
    });
    const retry = await c.chat.startRun(input, connection);
    assert.equal(retry.run.runId, first.run.runId);
    assert.equal(c.requests.length, 1);
    await assert.rejects(
      c.chat.startRun({ ...input, inputContext: { ...context, baseId: 'different' } }, connection),
      (error: unknown) =>
        (error as { detail?: { code: string } }).detail?.code === 'request-key-conflict',
    );
    await assert.rejects(
      c.chat.startRun({ ...input, requestKey: 'new' }, connection),
      (error: unknown) =>
        (error as { detail?: { code: string } }).detail?.code === 'knowledge-target-unavailable',
    );
    assert.equal(
      (await f.store().listMessages({ sessionId: 'session', limit: 20 })).items.length,
      2,
    );
    assert.equal(c.requests.length, 1);
    assert.throws(
      () =>
        f.raw().beginRun({
          sessionId: 'rolled-back',
          createSession: true,
          runId: 'invalid',
          inputMessageId: 'invalid-in',
          outputMessageId: 'invalid-out',
          requestKey: 'invalid',
          content: '整理',
          inputContext: context,
        }),
      (error: unknown) =>
        (error as { detail?: { code: string } }).detail?.code === 'knowledge-target-unavailable',
    );
    assert.equal(f.raw().getSession('rolled-back'), null, '拒绝时不得留下新会话或消息');
  },
);

test('继续任务核对原会话和目标，超限输入无法带入任务', { timeout: 20_000 }, async (t) => {
  const f = await fixture(t);
  const c = f.client();
  await assert.rejects(c.chat.startRun(input, connection, undefined, { origin: 'automation' }), {
    code: 'knowledge-context-unavailable',
  });
  await f.store().createKnowledgeTask({
    taskId: 'task',
    baseId: context.baseId,
    sessionId: 'session',
    goal: '剩余资料',
    status: 'pending',
    generation: 1,
    inputRevision: 1,
    ruleVersion: '1',
    manifestIds: [],
    versionIds: [],
    ranges: [],
    exclusions: [],
    runIds: [],
    issues: [],
    createdAt: 1,
    updatedAt: 1,
  });
  const continuation: MessageInputContext = {
    type: 'knowledge',
    version: 1,
    action: 'continue',
    baseId: context.baseId,
    baseName: context.baseName,
    taskId: 'task',
    goal: '剩余资料',
  };
  await f.store().createSession({ sessionId: 'other', title: '其他会话' });
  await assert.rejects(
    c.chat.startRun({ ...input, sessionId: 'other', inputContext: continuation }, connection),
    (error: unknown) =>
      (error as { detail?: { code: string } }).detail?.code === 'knowledge-task-unavailable',
  );
  await assert.rejects(
    c.chat.startRun({ ...input, inputContext: { ...continuation, taskId: 'missing' } }, connection),
    (error: unknown) =>
      (error as { detail?: { code: string } }).detail?.code === 'knowledge-task-unavailable',
  );
  await assert.rejects(c.chat.startRun({ ...input, content: 'a'.repeat(1_048_576) }, connection), {
    code: 'invalid-chat-input',
  });
  assert.equal(c.requests.length, 0);
  await c.send({ ...input, inputContext: continuation });
  assert.match(JSON.stringify(c.requests[0]), /taskId/);
  assert.equal(
    messageInputContextSchema.safeParse({ ...context, autoApprove: true }).success,
    false,
  );
  assert.equal(
    messageInputContextSchema.safeParse({ ...context, path: 'a'.repeat(4097) }).success,
    false,
  );
});
