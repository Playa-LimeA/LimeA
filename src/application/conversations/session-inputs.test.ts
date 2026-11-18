import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { getOfferingsOfProvider } from '@limea/model-catalog';
import { createModelDriver } from '../../backend/bootstrap/model-driver.ts';
import { createRunController } from '../../harness/core/run-controller.ts';
import type { RunCoordination } from '../../harness/ports/run-coordination.ts';
import { createReadTool } from '../../harness/tools/builtin/read.ts';
import { createFileReader } from '../../infrastructure/filesystem/file-reader.ts';
import { createWorkspacePaths } from '../../infrastructure/filesystem/workspace-paths.ts';
import { openDatabase } from '../../infrastructure/database/open-database.ts';
import type { ConversationStore } from '../ports/conversation-store.ts';
import { createChatService } from './chat-service.ts';
import { createCommandAuthorization } from './command-authorization.ts';
import { createToolPermissions } from './tool-permissions.ts';
import { coordinateSessionInputs } from './session-input-coordination.ts';
import { createSessionInputService, errorCode } from './session-input-service.ts';
import { protocolStream } from '../../../tests/fixtures/model-protocol-stream.ts';

const offering = getOfferingsOfProvider('deepseek').find(
  (record) => record.apiModelId === 'deepseek-v4-pro',
)!;
const connection = {
  offeringId: offering.id,
  apiKey: 'session-input-test-only',
  protocol: 'chat-completions' as const,
  baseURL: 'http://127.0.0.1:8199/queue',
  settings: { maxOutputTokens: 256 },
};

const frame = (delta: unknown, finish_reason: string | null = null) =>
  `data: ${JSON.stringify({ id: 'q', object: 'chat.completion.chunk', created: 1, model: 'test', choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
const readCall = (path: string) =>
  frame({
    tool_calls: [
      {
        index: 0,
        id: `call-${path.length}`,
        type: 'function',
        function: { name: 'Read', arguments: JSON.stringify({ file_path: path }) },
      },
    ],
  }) +
  frame({}, 'tool_calls') +
  'data: [DONE]\n\n';
const text = (value: string) => protocolStream('chat-completions', { chunks: [value] });

type Body = { messages: { role: string; content: unknown }[] };
type Reply = { body: string; gate?: Promise<void> };

async function setup(t: import('node:test').TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'limea-session-inputs-'));
  await writeFile(join(directory, 'alpha.md'), 'alpha');
  const database = await openDatabase({
    databasePath: join(directory, 'inputs.sqlite'),
    migrationsDirectory: resolve('src/infrastructure/database/migrations'),
  });
  const store = database.store as unknown as ConversationStore;
  const bodies: Body[] = [];
  const replies: Reply[] = [];
  const requested: (() => void)[] = [];
  const nextRequest = () => new Promise<void>((done) => requested.push(done));
  const finished = new Map<string, PromiseWithResolvers<string>>();
  const waitRun = (runId: string) => {
    let entry = finished.get(runId);
    if (!entry) finished.set(runId, (entry = Promise.withResolvers<string>()));
    return entry.promise;
  };
  const changes: string[] = [];
  // 与后台联合关闭同一事务：命令、子代理与用户引导任一待处理都不能结束。
  const inner: RunCoordination = {
    started: async () => {},
    permits: () => true,
    beforeStep: async () => [],
    afterStep: async () => {},
    async beforeComplete(run) {
      if ((await store.commandRunState({ runId: run.runId })).pending) return true;
      return !(await store.commandRunState({ runId: run.runId, close: true })).closed;
    },
    finishing: async () => {},
  };
  const permissions = createToolPermissions(store, createWorkspacePaths());
  const commandAuthorization = createCommandAuthorization(store);
  const inputsRef: { current?: ReturnType<typeof createSessionInputService> } = {};
  const runs = createRunController({
    store,
    coordination: coordinateSessionInputs(store, inner, (id) => changes.push(id)),
    tools: {
      store,
      definitions: [createReadTool(createFileReader())],
      authorize: (run, execution, signal, pending) =>
        permissions.authorize(run, execution, signal, pending),
      modelContext: (run) => commandAuthorization.modelContext(run),
    },
    emit(event) {
      if (event.type === 'run-finished' || event.type === 'run-unconfirmed') {
        if (!finished.has(event.runId)) finished.set(event.runId, Promise.withResolvers<string>());
        finished
          .get(event.runId)!
          .resolve(event.type === 'run-finished' ? event.status : 'unconfirmed');
        if (event.type === 'run-finished') inputsRef.current?.onRunFinished(event);
      }
    },
  });
  const chat = createChatService({
    conversations: store,
    runs,
    // 与后台装配一致：已进入请求的引导按运行与位置还原到历史。
    runtimeHistory: async (runId) =>
      (await store.sessionSteerHistory(runId)).map((o) => ({
        beforePartOrdinal: o.beforePartOrdinal,
        message: { role: 'user' as const, content: o.content },
      })),
    createModelDriver: (conn, level, profile, shell, _runId, _plan, mode, variant) =>
      createModelDriver(
        conn,
        level,
        {
          fetch: async (_url, init) => {
            bodies.push(JSON.parse(String(init?.body)) as Body);
            requested.shift()?.();
            const reply = replies.shift();
            if (!reply) return new Response('no reply', { status: 500 });
            await reply.gate;
            return new Response(reply.body, { headers: { 'content-type': 'text/event-stream' } });
          },
        },
        profile,
        shell,
        undefined,
        undefined,
        undefined,
        mode,
        variant,
      ),
  });
  const inputs = (inputsRef.current = createSessionInputService({
    store,
    isInternalSession: async () => false,
    startQueuedRun: chat.startQueuedRun,
    cancelRun: chat.cancelRun,
    resolveModelConnection: async () => ({
      connection,
      userProfile: undefined as never,
    }),
  }));
  t.after(async () => {
    await inputs.dispose();
    await chat.dispose();
    database.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const sessionId = `queue-${Math.random().toString(36).slice(2)}`;
  await store.createSession({ sessionId, title: sessionId });
  database.store.setSessionWorkspace({ sessionId, workspaceRoot: directory });
  const start = async (content: string, requestKey = crypto.randomUUID()) =>
    (await chat.startRun({ sessionId, requestKey, content, permissionMode: 'full' }, connection))
      .run;
  const enqueue = (content: string, steerRunId?: string) =>
    inputs.action({
      action: 'enqueue',
      sessionId,
      requestKey: crypto.randomUUID(),
      content,
      ...(steerRunId ? { steerRunId } : {}),
    });
  const runsOf = async () =>
    (await store.listMessages({ sessionId, limit: 50 })).items.filter((m) => m.role === 'user');
  return {
    directory,
    database,
    store,
    chat,
    inputs: inputs,
    sessionId,
    bodies,
    replies,
    nextRequest,
    waitRun,
    changes,
    start,
    enqueue,
    runsOf,
  };
}

const userTexts = (body: Body) =>
  body.messages.filter((m) => m.role === 'user').map((m) => JSON.stringify(m.content));

test('运行中普通排队不影响当前运行，正常完成后按先后逐条开启下一轮', async (t) => {
  const ctx = await setup(t);
  const release = Promise.withResolvers<void>();
  ctx.replies.push({ body: text('第一轮'), gate: release.promise });
  ctx.replies.push({ body: text('第二轮') }, { body: text('第三轮') });
  const requested = ctx.nextRequest();
  const run = await ctx.start('第一条');
  await requested;
  const a = await ctx.enqueue('排队一');
  const b = await ctx.enqueue('排队二');
  assert.equal(a.outcome, 'ok');
  assert.deepEqual(
    b.queue.items.map((item) => [item.content, item.state]),
    [
      ['排队一', 'queued'],
      ['排队二', 'queued'],
    ],
  );
  release.resolve();
  assert.equal(await ctx.waitRun(run.runId), 'completed');
  // 派发器按完成事件唤醒，逐条运行直到队列为空。
  for (let i = 0; i < 100 && ctx.bodies.length < 3; i++)
    await new Promise((r) => setTimeout(r, 20));
  await ctx.inputs.wake(ctx.sessionId);
  for (let i = 0; i < 100; i++) {
    const active = await ctx.store.getActiveRun(ctx.sessionId);
    const users = await ctx.runsOf();
    if (!active && users.length === 3) break;
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.deepEqual(
    (await ctx.runsOf()).map((m) => m.preview),
    ['第一条', '排队一', '排队二'],
  );
  const snapshot = await ctx.inputs.action({ action: 'snapshot', sessionId: ctx.sessionId });
  assert.equal(snapshot.queue.items.length, 0);
  assert.equal(snapshot.queue.paused, false);
});

test('引导在下一次模型请求中以用户身份出现在工具结果之后，不打断当前运行', async (t) => {
  const ctx = await setup(t);
  const release = Promise.withResolvers<void>();
  ctx.replies.push({ body: readCall(join(ctx.directory, 'alpha.md')), gate: release.promise });
  ctx.replies.push({ body: text('已按调整完成') });
  const requested = ctx.nextRequest();
  const run = await ctx.start('读文件');
  await requested;
  const steer = await ctx.enqueue('顺便总结一下', run.runId);
  assert.equal(steer.outcome, 'ok');
  assert.equal(steer.queue.items[0]?.state, 'steering');
  release.resolve();
  assert.equal(await ctx.waitRun(run.runId), 'completed');
  assert.equal(ctx.bodies.length, 2, '同一轮两步，没有新开一轮');
  const second = ctx.bodies[1]!.messages;
  const toolIndex = second.findIndex((m) => m.role === 'tool');
  const steerIndex = second.findIndex((m) => JSON.stringify(m.content).includes('顺便总结一下'));
  assert.ok(toolIndex >= 0 && steerIndex > toolIndex, '引导在完整工具结果之后');
  assert.equal(second[steerIndex]!.role, 'user');
  assert.doesNotMatch(JSON.stringify(second[steerIndex]!.content), /runtime|observation/i);
  const message = await ctx.store.getMessage(run.outputMessageId);
  assert.deepEqual(
    message?.steers?.map((s) => [s.content, s.state]),
    [['顺便总结一下', 'delivered']],
  );
  assert.equal((await ctx.runsOf()).length, 1, '引导不新增轮次');
  // 下一轮历史在同一位置还原引导，前缀与轮内续传一致。
  ctx.replies.push({ body: text('好') });
  const next = await ctx.start('谢谢');
  assert.equal(await ctx.waitRun(next.runId), 'completed');
  const third = ctx.bodies[2]!.messages;
  const notice = second.findIndex((m) => JSON.stringify(m.content).includes('Runtime notice'));
  assert.ok(notice > steerIndex);
  assert.deepEqual(third.slice(0, notice), second.slice(0, notice));
});

test('最终正文期间接受引导时同轮继续下一次请求；关闭后引导返回本轮已结束并留在队列', async (t) => {
  const ctx = await setup(t);
  const release = Promise.withResolvers<void>();
  ctx.replies.push({ body: text('看似最终回复'), gate: release.promise });
  ctx.replies.push({ body: text('按补充处理完毕') });
  const requested = ctx.nextRequest();
  const run = await ctx.start('写个结论');
  await requested;
  assert.equal((await ctx.enqueue('补充：要简短', run.runId)).outcome, 'ok');
  release.resolve();
  assert.equal(await ctx.waitRun(run.runId), 'completed');
  assert.equal(ctx.bodies.length, 2);
  assert.ok(userTexts(ctx.bodies[1]!).some((value) => value.includes('补充：要简短')));
  const output = await ctx.store.getMessage(run.outputMessageId);
  assert.match(output!.content, /看似最终回复[\s\S]*按补充处理完毕/);
  // 运行已结束：引导不伪报成功，保留为普通排队并开启下一轮。
  ctx.replies.push({ body: text('下一轮') });
  const late = await ctx.enqueue('晚到的补充', run.runId);
  assert.equal(late.outcome, 'run-closed');
  assert.equal(late.queue.items[0]?.state, 'queued');
  for (let i = 0; i < 100 && (await ctx.runsOf()).length < 2; i++)
    await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(
    (await ctx.runsOf()).map((m) => m.preview),
    ['写个结论', '晚到的补充'],
  );
});

test('会话级停止先暂停队列再取消运行，显式继续后才派发；有队列时直接发送被拒绝', async (t) => {
  const ctx = await setup(t);
  const release = Promise.withResolvers<void>();
  ctx.replies.push({ body: text('不会完成'), gate: release.promise });
  const requested = ctx.nextRequest();
  const run = await ctx.start('长任务');
  await requested;
  await ctx.enqueue('之后再做');
  await assert.rejects(ctx.start('插队'), (error) =>
    ['session-busy', 'session-input-pending'].includes(errorCode(error)),
  );
  const stopped = await ctx.inputs.action({ action: 'stop', sessionId: ctx.sessionId });
  assert.equal(stopped.queue.paused, true);
  assert.equal(stopped.queue.pauseReason, 'stopped');
  release.resolve();
  assert.equal(await ctx.waitRun(run.runId), 'cancelled');
  const afterCancel = await ctx.inputs.action({ action: 'snapshot', sessionId: ctx.sessionId });
  assert.equal(afterCancel.queue.pauseReason, 'stopped', '随停止取消的运行不改写暂停原因');
  await ctx.inputs.wake(ctx.sessionId);
  assert.equal((await ctx.runsOf()).length, 1, '暂停期间不派发');
  // 空闲时也不能越过排队消息直接发送。
  await assert.rejects(ctx.start('插队'), (error) => errorCode(error) === 'session-input-pending');
  const head = (await ctx.inputs.action({ action: 'snapshot', sessionId: ctx.sessionId })).queue
    .items[0]!;
  // 编辑中的队头不被跳过；继续后仍等待保存。
  const editing = await ctx.inputs.action({
    action: 'edit',
    sessionId: ctx.sessionId,
    inputId: head.inputId,
    version: head.version,
  });
  assert.equal(editing.queue.items[0]?.state, 'editing');
  await ctx.inputs.action({ action: 'resume', sessionId: ctx.sessionId });
  await ctx.inputs.wake(ctx.sessionId);
  assert.equal((await ctx.runsOf()).length, 1, '编辑中的队头不被跳过');
  const stale = await ctx.inputs.action({
    action: 'save',
    sessionId: ctx.sessionId,
    inputId: head.inputId,
    version: head.version,
    content: '旧版本',
  });
  assert.equal(stale.outcome, 'version-conflict');
  ctx.replies.push({ body: text('完成') });
  const saved = await ctx.inputs.action({
    action: 'save',
    sessionId: ctx.sessionId,
    inputId: head.inputId,
    version: editing.queue.items[0]!.version,
    content: '改过之后再做',
  });
  assert.equal(saved.outcome, 'ok');
  for (let i = 0; i < 100 && (await ctx.runsOf()).length < 2; i++)
    await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(
    (await ctx.runsOf()).map((m) => m.preview),
    ['长任务', '改过之后再做'],
  );
});

test('运行失败后暂停队列；未请求的引导退回排队，重启后需要显式继续', async (t) => {
  const ctx = await setup(t);
  const release = Promise.withResolvers<void>();
  ctx.replies.push({
    body: 'data: {"error":{"message":"boom"}}\n\n',
    gate: release.promise,
  });
  const requested = ctx.nextRequest();
  const run = await ctx.start('会失败');
  await requested;
  await ctx.enqueue('失败后的引导', run.runId);
  await ctx.enqueue('失败后的排队');
  release.resolve();
  assert.equal(await ctx.waitRun(run.runId), 'failed');
  const queue = (await ctx.inputs.action({ action: 'snapshot', sessionId: ctx.sessionId })).queue;
  assert.equal(queue.paused, true);
  assert.equal(queue.pauseReason, 'failed');
  assert.deepEqual(
    queue.items.map((item) => [item.content, item.state]),
    [
      ['失败后的引导', 'queued'],
      ['失败后的排队', 'queued'],
    ],
  );
  assert.equal((await ctx.store.getMessage(run.outputMessageId))?.steers, undefined);
  // 重启：解除暂停的队列也恢复为需要显式继续。
  await ctx.inputs.action({ action: 'resume', sessionId: ctx.sessionId });
  ctx.database.store.interruptRuns('process-interrupted');
  const restarted = (await ctx.inputs.action({ action: 'snapshot', sessionId: ctx.sessionId }))
    .queue;
  assert.equal(restarted.paused, true);
  assert.equal(restarted.pauseReason, 'restart');
});
