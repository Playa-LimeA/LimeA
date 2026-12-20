import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { getOfferingsOfProvider } from '@limea/model-catalog';
import { createModelDriver } from '../../backend/bootstrap/model-driver.ts';
import { createRunController } from '../../harness/core/run-controller.ts';
import type { RunCoordination } from '../../harness/ports/run-coordination.ts';
import type { SkillReader } from '../../harness/ports/skill-reader.ts';
import type { ToolExecution } from '../../harness/ports/tool-store.ts';
import { createReadTool } from '../../harness/tools/builtin/read.ts';
import { createSkillTool } from '../../harness/tools/builtin/skill.ts';
import { createFileReader } from '../../infrastructure/filesystem/file-reader.ts';
import { canonicalWorkspace } from '../../infrastructure/filesystem/workspace-path.ts';
import { createWorkspacePaths } from '../../infrastructure/filesystem/workspace-paths.ts';
import { openDatabase } from '../../infrastructure/database/open-database.ts';
import type { ConversationStore } from '../ports/conversation-store.ts';
import { createWorkspaceService } from '../projects/workspaces.ts';
import { createChatService } from './chat-service.ts';
import { createCommandAuthorization } from './command-authorization.ts';
import { createToolPermissions } from './tool-permissions.ts';
import { coordinateSessionInputs } from './session-input-coordination.ts';
import { createSessionInputService, errorCode } from './session-input-service.ts';
import { protocolStream } from '../../../tests/fixtures/model-protocol-stream.ts';
import { readProtocolStream } from '../../../tests/fixtures/read-protocol-stream.ts';

const offering = getOfferingsOfProvider('deepseek').find(
  (record) => record.apiModelId === 'deepseek-v4-pro',
)!;
const alternateOffering = getOfferingsOfProvider('deepseek').find(
  (record) => record.apiModelId === 'deepseek-flash',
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

type Body = { model: string; messages: { role: string; content: unknown }[] };
type Reply = { body: string; gate?: Promise<void> };
type SkillHooks = Pick<
  NonNullable<Parameters<typeof createRunController>[0]['tools']>,
  'prepareSkillContext' | 'skillToolCommitted'
> & {
  read?: SkillReader['load'];
  onPersisted?: (execution: ToolExecution) => void;
  contextWindow?: number;
  recordAttempts?: boolean;
};

async function setup(
  t: import('node:test').TestContext,
  projectInstructions?: {
    workspace: 'project' | 'conversation';
    read: (signal: AbortSignal) => string | undefined | Promise<string | undefined>;
  },
  skill?: SkillHooks,
) {
  const directory = await mkdtemp(join(tmpdir(), 'limea-session-inputs-'));
  await writeFile(join(directory, 'alpha.md'), 'alpha');
  const database = await openDatabase({
    databasePath: join(directory, 'inputs.sqlite'),
    migrationsDirectory: resolve('src/infrastructure/database/migrations'),
  });
  const store = database.store as unknown as ConversationStore;
  const modelConnection =
    skill?.contextWindow === undefined
      ? connection
      : { ...connection, contextWindow: skill.contextWindow };
  const workspaces = projectInstructions
    ? createWorkspaceService(store, join(directory, 'data'), canonicalWorkspace)
    : undefined;
  await workspaces?.initialize();
  const secondaryPath = join(directory, 'secondary');
  const root = await canonicalWorkspace(directory);
  const project =
    projectInstructions?.workspace === 'project'
      ? await workspaces!.saveProject(
          {
            name: '规则测试',
            primary: root,
            folders: [
              root,
              await mkdir(secondaryPath).then(() => canonicalWorkspace(secondaryPath)),
            ],
          },
          'work',
        )
      : undefined;
  const instructionReads: string[] = [];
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
    ...(skill?.recordAttempts ? { attempts: store } : {}),
    coordination: coordinateSessionInputs(store, inner, (id) => changes.push(id)),
    tools: {
      store: skill?.onPersisted
        ? {
            ...store,
            async finishTool(input) {
              const tool = await store.finishTool(input);
              skill.onPersisted?.(tool);
              return tool;
            },
          }
        : store,
      definitions: [
        createReadTool(createFileReader()),
        ...(skill
          ? [createSkillTool({ load: skill.read ?? (async () => assert.fail('未请求技能工具')) })]
          : []),
      ],
      ...(skill?.prepareSkillContext ? { prepareSkillContext: skill.prepareSkillContext } : {}),
      ...(skill?.skillToolCommitted ? { skillToolCommitted: skill.skillToolCommitted } : {}),
      authorize: (run, execution, signal, pending) =>
        permissions.authorize(run, execution, signal, pending),
      modelContext: (run) => commandAuthorization.modelContext(run),
      ...(project && {
        // 历史图片投影也可能在当前用户消息前插入一条用户角色的上下文。
        async prepareModelMessages(_run, messages) {
          return [
            { role: 'user', content: '图片投影参考' },
            ...messages.map((message) => ({ ...message })),
          ];
        },
      }),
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
    ...(workspaces ? { workspaces } : {}),
    ...(projectInstructions && {
      async loadProjectInstructions(workspaceRoot: string, signal: AbortSignal) {
        instructionReads.push(workspaceRoot);
        return projectInstructions.read(signal);
      },
    }),
    ...(project && {
      characterSnapshots: true,
      async resolveStepModel() {
        return { connection: { ...connection, offeringId: alternateOffering.id } };
      },
    }),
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
      connection: modelConnection,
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
  if (!workspaces) database.store.setSessionWorkspace({ sessionId, workspaceRoot: directory });
  const start = async (content: string, requestKey = crypto.randomUUID()) =>
    (
      await chat.startRun(
        {
          sessionId,
          requestKey,
          content,
          permissionMode: 'full',
          ...(project ? { workspaceId: project.workspaceId } : {}),
        },
        modelConnection,
      )
    ).run;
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
    root,
    instructionReads,
  };
}

const userTexts = (body: Body) =>
  body.messages.filter((m) => m.role === 'user').map((m) => JSON.stringify(m.content));

function preloadCandidate(name: string, content: string) {
  const message = { role: 'user' as const, content };
  return {
    name,
    preview: message,
    async materialize() {
      return { message, async revalidate() {} };
    },
  };
}

test('宿主技能入口仅接收当前轮人类原文及已冻结的补充消息', async (t) => {
  const inputs: string[][] = [];
  const automaticSkillBody = 'Manual skill chosen by a person during scheduled work.';
  const automaticSteer = '[$值班](skill://human-scheduled-steer)';
  const ctx = await setup(t, undefined, {
    async prepareSkillContext(_run, { texts }) {
      inputs.push([...texts]);
      return {
        candidates: texts.includes(automaticSteer)
          ? [preloadCandidate('human-scheduled-steer', automaticSkillBody)]
          : [],
        notices: [],
      };
    },
  });
  const release = Promise.withResolvers<void>();
  const releaseAutomatic = Promise.withResolvers<void>();
  ctx.replies.push(
    { body: readCall(join(ctx.root, 'alpha.md')), gate: release.promise },
    { body: text('完成') },
    { body: text('排队完成') },
    { body: readCall(join(ctx.root, 'alpha.md')), gate: releaseAutomatic.promise },
    { body: text('定时完成') },
  );
  const firstRequest = ctx.nextRequest();
  const nextRequest = ctx.nextRequest();
  const queuedRequest = ctx.nextRequest();
  const run = await ctx.start('本轮最初的用户消息');
  try {
    await firstRequest;
    assert.deepEqual(inputs, [['本轮最初的用户消息']]);
    assert.equal((await ctx.enqueue('[$追加](skill://steered)', run.runId)).outcome, 'ok');
    assert.equal((await ctx.enqueue('[$排队](skill://queued)')).outcome, 'ok');
  } finally {
    release.resolve();
  }
  await nextRequest;
  assert.equal(await ctx.waitRun(run.runId), 'completed');
  await queuedRequest;
  const queued = (await ctx.runsOf()).find((message) => message.runId !== run.runId);
  assert.ok(queued);
  assert.equal(await ctx.waitRun(queued.runId), 'completed');
  const automaticRequest = ctx.nextRequest();
  const automation = await ctx.chat.startRun(
    {
      sessionId: ctx.sessionId,
      requestKey: crypto.randomUUID(),
      content: '[$任务](skill://automation)',
      permissionMode: 'full',
    },
    connection,
    undefined,
    { origin: 'automation' },
  );
  try {
    await automaticRequest;
    assert.equal(inputs.length, 3);
    assert.doesNotMatch(userTexts(ctx.bodies.at(-1)!).join('\n'), /Manual skill chosen/);
    assert.equal((await ctx.enqueue(automaticSteer, automation.run.runId)).outcome, 'ok');
  } finally {
    releaseAutomatic.resolve();
  }
  assert.equal(await ctx.waitRun(automation.run.runId), 'completed');
  assert.deepEqual(inputs, [
    ['本轮最初的用户消息'],
    ['本轮最初的用户消息', '[$追加](skill://steered)'],
    ['[$排队](skill://queued)'],
    [automaticSteer],
  ]);
  assert.ok(userTexts(ctx.bodies.at(-1)!).some((message) => message.includes(automaticSkillBody)));
});

test('新会话的可选技能超出预算时只省略正文，正文请求仍发出', async (t) => {
  const fitted = 'First skill fits. ' + 'x'.repeat(10800);
  const oversized = 'Second skill does not fit. ' + 'y'.repeat(13600);
  const ctx = await setup(t, undefined, {
    contextWindow: 8192,
    async prepareSkillContext() {
      return {
        notices: [],
        candidates: [preloadCandidate('first', fitted), preloadCandidate('second', oversized)],
      };
    },
  });
  ctx.replies.push({ body: text('回答继续发送') });
  const run = await ctx.start('请使用 [$第一项](skill://first) 和 [$第二项](skill://second)');
  assert.equal(await ctx.waitRun(run.runId), 'completed');
  assert.equal(ctx.bodies.length, 1);
  const received = userTexts(ctx.bodies[0]!).join('\n');
  assert.match(received, /First skill fits/);
  assert.doesNotMatch(received, /Second skill does not fit/);
  assert.match(received, /省略 1 项|1 selected skill bodies were omitted/);
});

test('上一轮预加载正文的实测占用不阻断没有技能的下一轮', async (t) => {
  const skillBody = 'Request-only skill body. ' + 'x'.repeat(11000);
  const mention = '[$第一项](skill://first)';
  const ctx = await setup(t, undefined, {
    contextWindow: 8192,
    recordAttempts: true,
    async prepareSkillContext(_run, { texts }) {
      if (texts.includes(mention))
        return { notices: [], candidates: [preloadCandidate('first', skillBody)] };
    },
  });
  ctx.replies.push(
    { body: text('本轮结束').replace('"prompt_tokens":10', '"prompt_tokens":7600') },
    { body: text('下一轮正常回答') },
  );
  const first = await ctx.start(mention);
  assert.equal(await ctx.waitRun(first.runId), 'completed');
  assert.match(userTexts(ctx.bodies[0]!).join('\n'), /Request-only skill body/);
  const [attempt] = await ctx.store.listModelAttempts({
    sessionId: ctx.sessionId,
    runId: first.runId,
  });
  assert.equal(attempt?.usage?.inputTokens, 7600);
  assert.ok(attempt?.skillPreloadTokens && attempt.skillPreloadTokens > 3000);

  const next = await ctx.start('普通后续问题');
  assert.equal(await ctx.waitRun(next.runId), 'completed');
  assert.equal(ctx.bodies.length, 2);
  assert.doesNotMatch(userTexts(ctx.bodies[1]!).join('\n'), /Request-only skill body/);
});

test('隐式技能正文结果提交后才激活资源，并传给下一次请求', async (t) => {
  const states: string[] = [];
  const directory = join(tmpdir(), 'temporary-skill-copy');
  const ctx = await setup(t, undefined, {
    async prepareSkillContext(_run, { texts }) {
      assert.deepEqual(texts, ['没有显式技能点名的用户消息']);
      return undefined;
    },
    async read() {
      states.push('load');
      return {
        name: 'example',
        content: 'body',
        references: [],
        scripts: [],
        assets: [],
        truncated: false,
        directory,
      };
    },
    onPersisted(tool) {
      assert.equal(tool.status, 'succeeded');
      assert.equal(tool.result?.type, 'skill');
      states.push('persist');
    },
    skillToolCommitted(_run, result) {
      assert.equal(result.directory, directory);
      states.push('activate');
    },
  });
  ctx.replies.push(
    { body: readProtocolStream('chat-completions', { name: 'example' }, { name: 'Skill' }) },
    { body: text('技能工作完成') },
  );
  const run = await ctx.start('没有显式技能点名的用户消息');
  assert.equal(await ctx.waitRun(run.runId), 'completed');
  assert.deepEqual(states, ['load', 'persist', 'activate']);
  assert.ok(
    ctx.bodies[1]?.messages.some(
      ({ role, content }) =>
        role === 'tool' && JSON.stringify(content).includes('temporary-skill-copy'),
    ),
  );
});

test('项目约定跟随真实用户输入，同轮复用快照，普通排队在下一轮重新读取', async (t) => {
  let instructions = '项目约定第一版';
  const ctx = await setup(t, { workspace: 'project', read: () => instructions });
  const release = Promise.withResolvers<void>();
  ctx.replies.push(
    { body: readCall(join(ctx.root, 'alpha.md')), gate: release.promise },
    { body: text('已按约定完成') },
    { body: text('已按新约定完成') },
  );
  const firstRequested = ctx.nextRequest();
  const toolFollowupRequested = ctx.nextRequest();
  const queuedRequested = ctx.nextRequest();
  const run = await ctx.start('读取项目文件');
  const expectRequest = async (request: Promise<void>) => {
    const received = await Promise.race([
      request.then(() => true),
      ctx.waitRun(run.runId).then(() => false),
    ]);
    if (!received) assert.fail((await ctx.store.getRun(run.runId))?.errorCode ?? '模型请求未发送');
  };
  try {
    await expectRequest(firstRequested);
    assert.deepEqual(ctx.instructionReads, [ctx.root]);
    assert.equal(run.projectRoots?.length, 2);
    instructions = '项目约定第二版';
    assert.equal((await ctx.enqueue('补充引导', run.runId)).outcome, 'ok');
    assert.equal((await ctx.enqueue('排队的工作')).outcome, 'ok');
  } finally {
    release.resolve();
  }
  await expectRequest(toolFollowupRequested);
  assert.equal(await ctx.waitRun(run.runId), 'completed');
  await queuedRequested;
  const queued = (await ctx.runsOf()).find((message) => message.preview === '排队的工作')!;
  assert.equal(await ctx.waitRun(queued.runId), 'completed');
  assert.deepEqual(ctx.instructionReads, [ctx.root, ctx.root]);
  assert.deepEqual(
    ctx.bodies.map((body) => body.model),
    [offering.apiModelId, alternateOffering.apiModelId, offering.apiModelId],
    '续调切换模型，下一轮仍从自己准入的连接开始',
  );

  const [first, followup, next] = ctx.bodies.map(userTexts);
  for (const messages of [first!, followup!]) {
    assert.ok(messages.some((message) => message.includes('图片投影参考')));
    assert.deepEqual(
      messages
        .filter((message) => message.includes('项目约定第一版'))
        .map((message) => message.includes('读取项目文件')),
      [true],
      '只随原始用户正文，不交给投影消息或后续引导',
    );
    assert.ok(messages.every((message) => !message.includes('项目约定第二版')));
  }
  assert.ok(followup!.some((message) => message.includes('补充引导')));
  assert.ok(next!.every((message) => !message.includes('项目约定第一版')));
  assert.ok(
    next!.some((message) => message.includes('排队的工作') && message.includes('项目约定第二版')),
  );
});

test('普通托管工作区发送不会读取项目约定', async (t) => {
  const ctx = await setup(t, { workspace: 'conversation', read: () => '不得发送的文本' });
  ctx.replies.push({ body: text('普通答复') });
  const run = await ctx.start('普通消息');
  assert.ok(run.workspaceRoot);
  assert.equal(await ctx.waitRun(run.runId), 'completed');
  assert.deepEqual(ctx.instructionReads, []);
  assert.doesNotMatch(JSON.stringify(ctx.bodies), /不得发送的文本/);
});

test('读取项目约定时取消运行会阻止模型请求', async (t) => {
  const reading = Promise.withResolvers<void>();
  const ctx = await setup(t, {
    workspace: 'project',
    async read(signal) {
      reading.resolve();
      if (!signal.aborted)
        await new Promise<void>((done) =>
          signal.addEventListener('abort', () => done(), { once: true }),
        );
      signal.throwIfAborted();
      return undefined;
    },
  });
  const run = await ctx.start('取消的项目消息');
  await reading.promise;
  await ctx.chat.cancelRun(run.runId);
  assert.equal(await ctx.waitRun(run.runId), 'cancelled');
  assert.deepEqual(ctx.instructionReads, [ctx.root]);
  assert.deepEqual(ctx.bodies, []);
});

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

test('引导在冻结、请求中与送达阶段依次通知变更并原子切换队列与过程区归属', async (t) => {
  const preparingSecond = Promise.withResolvers<void>();
  const releasePrepare = Promise.withResolvers<void>();
  const releaseFirst = Promise.withResolvers<void>();
  const releaseSecond = Promise.withResolvers<void>();
  const ctx = await setup(t, undefined, {
    async prepareSkillContext(_run, { texts }) {
      if (texts.includes('中途调整')) {
        preparingSecond.resolve();
        await releasePrepare.promise;
      }
      return undefined;
    },
  });
  ctx.replies.push(
    { body: readCall(join(ctx.directory, 'alpha.md')), gate: releaseFirst.promise },
    { body: text('已按调整完成'), gate: releaseSecond.promise },
  );
  const firstRequest = ctx.nextRequest();
  const secondRequest = ctx.nextRequest();
  const run = await ctx.start('先读文件');
  try {
    await firstRequest;
    assert.deepEqual(ctx.changes, [], '无引导的步骤不发出队列变更通知');
    assert.equal((await ctx.enqueue('中途调整', run.runId)).outcome, 'ok');
    releaseFirst.resolve();
    await preparingSecond.promise;
    assert.equal(ctx.changes.length, 1, '冻结引导后通知界面刷新');
    const frozen = (await ctx.inputs.action({ action: 'snapshot', sessionId: ctx.sessionId }))
      .queue;
    assert.deepEqual(
      frozen.items.map((item) => [item.content, item.state]),
      [['中途调整', 'frozen']],
    );
    assert.deepEqual(frozen.steers, [], '尚未进入请求的冻结引导不进入过程区');
    releasePrepare.resolve();
    await secondRequest;
    assert.equal(ctx.changes.length, 2, '进入请求后通知界面将引导移出输入框队列');
    const requested = (await ctx.inputs.action({ action: 'snapshot', sessionId: ctx.sessionId }))
      .queue;
    assert.deepEqual(requested.items, []);
    assert.deepEqual(
      requested.steers.map((steer) => [steer.content, steer.state]),
      [['中途调整', 'requested']],
    );
    releaseSecond.resolve();
    assert.equal(await ctx.waitRun(run.runId), 'completed');
    assert.equal(ctx.changes.length, 3, '步骤完成后通知引导已送达');
    const delivered = (await ctx.inputs.action({ action: 'snapshot', sessionId: ctx.sessionId }))
      .queue;
    assert.deepEqual(delivered.items, []);
    assert.deepEqual(
      delivered.steers.map((steer) => [steer.content, steer.state]),
      [['中途调整', 'delivered']],
    );
    assert.deepEqual(
      (await ctx.store.getMessage(run.outputMessageId))?.steers?.map((steer) => [
        steer.content,
        steer.state,
      ]),
      [['中途调整', 'delivered']],
    );
  } finally {
    releaseFirst.resolve();
    releasePrepare.resolve();
    releaseSecond.resolve();
  }
});

test('冻结后在发起请求前取消运行时，引导不出现在过程区并干净退回普通排队', async (t) => {
  const preparingSecond = Promise.withResolvers<void>();
  const releaseFirst = Promise.withResolvers<void>();
  const ctx = await setup(t, undefined, {
    async prepareSkillContext(_run, { texts, signal }) {
      if (texts.includes('准备期取消的引导')) {
        preparingSecond.resolve();
        if (!signal.aborted)
          await new Promise<void>((done) =>
            signal.addEventListener('abort', () => done(), { once: true }),
          );
        signal.throwIfAborted();
      }
      return undefined;
    },
  });
  ctx.replies.push({
    body: readCall(join(ctx.directory, 'alpha.md')),
    gate: releaseFirst.promise,
  });
  const firstRequest = ctx.nextRequest();
  const run = await ctx.start('先读文件');
  try {
    await firstRequest;
    assert.equal((await ctx.enqueue('准备期取消的引导', run.runId)).outcome, 'ok');
    releaseFirst.resolve();
    await preparingSecond.promise;
    const frozen = (await ctx.inputs.action({ action: 'snapshot', sessionId: ctx.sessionId }))
      .queue;
    assert.deepEqual(
      frozen.items.map((item) => [item.content, item.state]),
      [['准备期取消的引导', 'frozen']],
    );
    assert.deepEqual(frozen.steers, []);
    await ctx.chat.cancelRun(run.runId);
    assert.equal(await ctx.waitRun(run.runId), 'cancelled');
    assert.equal(ctx.bodies.length, 1, '取消发生在第二次模型请求之前');
    const settled = (await ctx.inputs.action({ action: 'snapshot', sessionId: ctx.sessionId }))
      .queue;
    assert.deepEqual(
      settled.items.map((item) => [item.content, item.state]),
      [['准备期取消的引导', 'queued']],
    );
    assert.deepEqual(settled.steers, []);
    assert.equal((await ctx.store.getMessage(run.outputMessageId))?.steers, undefined);
  } finally {
    releaseFirst.resolve();
  }
});
