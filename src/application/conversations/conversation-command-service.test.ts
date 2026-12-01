import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test, { type TestContext } from 'node:test';
import { createRunController } from '../../harness/core/run-controller.ts';
import type { ModelPreferences } from '../../shared/contracts/model-preferences.ts';
import type { ModelDriver } from '../../harness/ports/model-driver.ts';
import { openDatabase } from '../../infrastructure/database/open-database.ts';
import { canonicalWorkspace } from '../../infrastructure/filesystem/workspace-path.ts';
import type { ConversationCommandReceipt } from '../../shared/contracts/conversation-commands.ts';
import type { ConversationStore } from '../ports/conversation-store.ts';
import type {
  ContextArchiveStore,
  ContextCompactionProgressStore,
} from '../ports/context-archive-store.ts';
import { createWorkspaceService } from '../projects/workspaces.ts';
import { createChatService } from './chat-service.ts';
import { createContextArchiveService } from './context-archive-service.ts';
import { createConversationCommandService } from './conversation-command-service.ts';

type Request = Parameters<ModelDriver['stream']>[0];
const connection = { offeringId: 'command-fixture', apiKey: 'local-fixture' };
const sourceSessionId = 'command-source';

async function fixture(
  t: TestContext,
  stream?: ModelDriver['stream'],
  options: {
    smallBatches?: boolean;
    pauseAdmission?: Promise<void>;
    preferences?: () => ModelPreferences;
    projectInstructions?: string;
  } = {},
) {
  const directory = await mkdtemp(join(tmpdir(), 'limea-conversation-commands-'));
  const db = await openDatabase({
    databasePath: join(directory, 'state.sqlite'),
    migrationsDirectory: resolve('src/infrastructure/database/migrations'),
  });
  const store = Object.fromEntries(
    Object.entries(db.store).map(([name, method]) => [
      name,
      async (...args: unknown[]) => Reflect.apply(method, db.store, args),
    ]),
  ) as unknown as ConversationStore & ContextArchiveStore & ContextCompactionProgressStore;
  const workspaces = options.projectInstructions
    ? createWorkspaceService(store, join(directory, 'data'), canonicalWorkspace)
    : undefined;
  await workspaces?.initialize();
  const project = await workspaces?.register(directory);
  const instructionReads: string[] = [];
  const finished = new Map<string, PromiseWithResolvers<void>>();
  const completion = (runId: string) => {
    let value = finished.get(runId);
    if (!value) {
      value = Promise.withResolvers<void>();
      finished.set(runId, value);
    }
    return value;
  };
  const requests: Request[] = [];
  const variants: (string | undefined)[] = [];
  const runs = createRunController({
    readModelPreferences: async () =>
      options.preferences?.() ?? {
        timeoutMs: 60_000,
        retryCount: 0,
        contextCompactionMode: 'index',
      },
    store: options.pauseAdmission
      ? {
          ...store,
          async beginRun(input) {
            const run = await store.beginRun(input);
            await options.pauseAdmission;
            return run;
          },
        }
      : store,
    emit(event) {
      if (event.type === 'run-finished') completion(event.runId).resolve();
    },
  });
  const archive = createContextArchiveService({ store });
  const chat = createChatService({
    conversations: options.smallBatches
      ? {
          ...store,
          listOldestMessages: (input) => store.listOldestMessages({ ...input, limit: 2 }),
        }
      : store,
    runs,
    ...(workspaces ? { workspaces } : {}),
    ...(options.projectInstructions && {
      async loadProjectInstructions(workspaceRoot: string) {
        instructionReads.push(workspaceRoot);
        return options.projectInstructions;
      },
    }),
    measureHistory: options.smallBatches
      ? async (input) => {
          const size = await store.measureContextArchiveHistory(input);
          return { ...size, messageCount: size.messageCount > 2 ? 2049 : size.messageCount };
        }
      : store.measureContextArchiveHistory,
    contextArchive: {
      ...archive,
      getHead: store.getContextArchiveHead,
    },
    createModelDriver(_connection, _level, _profile, _shell, _runId, _search, _mode, variant) {
      variants.push(variant);
      return {
        contextWindow: 100_000,
        maxOutputTokens: 1000,
        toolsSupported: !project && variant !== 'side-chat',
        async *stream(input) {
          requests.push({ ...input, messages: structuredClone(input.messages) });
          if (stream) {
            yield* stream(input);
            return;
          }
          yield {
            type: 'text-delta',
            delta: input.contextSummary ? '已整理历史摘要' : '模型正式回答',
          };
          yield { type: 'finish', finishReason: 'stop' };
        },
      };
    },
  });
  const commands = createConversationCommandService({ conversations: store, chat });
  await store.createSession({
    sessionId: sourceSessionId,
    title: '命令测试',
    conversationMode: 'work',
  });
  let ordinal = 0;
  const seed = async (
    content = '历史问题',
    answer = '历史回答',
    status: 'completed' | 'cancelled' = 'completed',
  ) => {
    const id = `seed-${++ordinal}`;
    const run = await store.beginRun({
      sessionId: sourceSessionId,
      runId: id,
      requestKey: id,
      inputMessageId: `${id}-input`,
      outputMessageId: `${id}-output`,
      content,
      ...(project && {
        workspaceId: project.workspaceId,
        workspaceRoot: project.root,
        projectRevision: project.revision,
        permissionMode: 'auto' as const,
      }),
    });
    await store.finishRun({ runId: id, revision: 1, status, content: answer });
    return run;
  };
  const settle = async (receipt: ConversationCommandReceipt) => {
    if (receipt.targetRunId) await completion(receipt.targetRunId).promise;
    return (await commands.get({ requestKey: receipt.requestKey }))!;
  };
  t.after(async () => {
    await chat.dispose();
    db.close();
    assert.ok(directory.startsWith(join(tmpdir(), 'limea-conversation-commands-')));
    await rm(directory, { recursive: true, force: true, maxRetries: 5 });
  });
  return { store, commands, chat, seed, settle, requests, variants, project, instructionReads };
}

test('纯分支和侧聊无需模型，重复请求固定目标和锚点', async (t) => {
  const f = await fixture(t);
  const anchor = await f.seed();
  const input = {
    requestKey: 'branch-open',
    sourceSessionId,
    command: 'branch' as const,
    content: '',
  };
  const branch = await f.commands.submit(input);
  assert.equal(branch.stage, 'completed');
  assert.equal(branch.anchorMessageId, anchor.outputMessageId);
  assert.notEqual(branch.targetSessionId, sourceSessionId);
  assert.equal(branch.targetRunId, null);
  await f.seed('新的问题', '新的模型回答');
  assert.deepEqual(await f.commands.submit(input), branch);
  const side = await f.commands.submit({ ...input, requestKey: 'side-open', command: 'side-chat' });
  const second = await f.commands.submit({
    ...input,
    requestKey: 'side-again',
    command: 'side-chat',
  });
  assert.equal(side.targetSessionId, second.targetSessionId);
  assert.equal(side.anchorMessageId, 'seed-2-output');
  assert.equal(side.targetRunId, null);
  assert.equal(f.requests.length, 0);
});

test('纯压缩绕过百分比门槛并保留最近问答，不产生普通模型回答', async (t) => {
  const f = await fixture(t);
  await f.seed('应该归档的早期问题', '早期回答');
  const latest = await f.seed('保留最近问题', '保留最近回答');
  const input = {
    requestKey: 'compact-only',
    sourceSessionId,
    command: 'compact' as const,
    content: '',
  };
  const done = await f.settle(await f.commands.submit(input, connection));
  assert.equal(done.stage, 'completed');
  assert.equal(done.bodyDispatched, false);
  assert.ok(f.requests.length > 0);
  assert.ok(f.requests.every((request) => request.contextSummary === true));
  const head = await f.store.getContextCompaction(sourceSessionId);
  assert.equal(head?.throughSequence, 2);
  const output = await f.store.getMessage(
    (await f.store.getRun(done.targetRunId!))!.outputMessageId,
  );
  assert.equal(output?.content, '上下文已压缩');
  assert.equal(output?.command?.modelVisible, false);
  const count = f.requests.length;
  assert.equal((await f.commands.submit(input)).targetRunId, done.targetRunId);
  const noop = await f.settle(
    await f.commands.submit({ ...input, requestKey: 'compact-noop' }, connection),
  );
  assert.equal(f.requests.length, count);
  assert.equal(
    (await f.store.getMessage((await f.store.getRun(noop.targetRunId!))!.outputMessageId))?.content,
    '无需压缩',
  );
  const branch = await f.commands.submit({
    ...input,
    requestKey: 'branch-after-local',
    command: 'branch',
  });
  assert.equal(branch.anchorMessageId, latest.outputMessageId);
});

test('带正文压缩先整理再普通回答，命令重试不重新派发已执行正文', async (t) => {
  const f = await fixture(t);
  await f.seed('较早材料');
  await f.seed('最新材料');
  const done = await f.settle(
    await f.commands.submit(
      {
        requestKey: 'compact-body',
        sourceSessionId,
        command: 'compact',
        content: '这次继续的问题',
      },
      connection,
    ),
  );
  assert.equal(done.bodyDispatched, true);
  const ordinary = f.requests.filter((request) => !request.contextSummary);
  assert.equal(ordinary.length, 1);
  assert.equal(f.requests.at(-1), ordinary[0]);
  assert.match(JSON.stringify(ordinary[0]!.messages), /这次继续的问题/);
  const count = f.requests.length;
  assert.equal(
    (await f.commands.retry({ requestKey: done.requestKey })).targetRunId,
    done.targetRunId,
  );
  assert.equal(f.requests.length, count);
});

test('压缩只在项目正文确实进入正式回复时读取约定，模型不支持工具也可接收', async (t) => {
  const instructions = '请使用项目验收脚本';
  const f = await fixture(t, undefined, { projectInstructions: instructions });
  await f.seed('最早一轮');
  await f.seed('最近一轮');
  const command = { sourceSessionId, command: 'compact' as const };
  const compactOnly = await f.settle(
    await f.commands.submit({ ...command, requestKey: 'project-compact', content: '' }, connection),
  );
  assert.equal(compactOnly.stage, 'completed');
  assert.deepEqual(f.instructionReads, []);
  assert.ok(f.requests.length > 0 && f.requests.every((request) => request.contextSummary));

  await f.seed('新增一轮');
  const content = '回答项目问题';
  const withReply = await f.settle(
    await f.commands.submit(
      { ...command, requestKey: 'project-compact-with-text', content },
      connection,
    ),
  );
  assert.equal(withReply.stage, 'completed');
  assert.ok(withReply.bodyDispatched);
  assert.deepEqual(f.instructionReads, [f.project!.root]);
  assert.ok(
    f.requests
      .filter((request) => request.contextSummary)
      .every((request) => request.projectInstructions === undefined),
  );
  const [reply, ...otherReplies] = f.requests.filter((request) => !request.contextSummary);
  assert.deepEqual(otherReplies, []);
  assert.equal(reply?.projectInstructions?.text, instructions);
  assert.deepEqual(reply.messages[reply.projectInstructions.userMessageIndex], {
    role: 'user',
    content,
  });
});

test('压缩失败留下未派发正文，显式重试仅派发一次且历史不重复旧正文', async (t) => {
  let fail = true;
  const f = await fixture(t, async function* (request) {
    if (request.contextSummary && fail) throw new Error('fixture compaction failure');
    yield { type: 'text-delta', delta: request.contextSummary ? '恢复归档摘要' : '新回答' };
    yield { type: 'finish', finishReason: 'stop' };
  });
  await f.seed('早期资料');
  await f.seed('最新资料');
  const first = await f.settle(
    await f.commands.submit(
      {
        requestKey: 'compact-fail',
        sourceSessionId,
        command: 'compact',
        content: '只应出现一次的正文',
      },
      connection,
    ),
  );
  assert.equal(first.stage, 'failed');
  assert.equal(first.bodyDispatched, false);
  const page = await f.store.listMessages({ sessionId: sourceSessionId, modelHistory: true });
  assert.ok(page.items.every((message) => message.runId !== first.targetRunId));
  fail = false;
  const second = await f.settle(
    await f.commands.retry({ requestKey: first.requestKey }, connection),
  );
  assert.notEqual(second.targetRunId, first.targetRunId);
  assert.equal(second.compactionThroughSequence, first.compactionThroughSequence);
  const ordinary = f.requests.filter((request) => !request.contextSummary);
  assert.equal(ordinary.length, 1);
  const text = JSON.stringify(ordinary[0]!.messages);
  assert.equal(text.split('只应出现一次的正文').length - 1, 1);
});

test('压缩取消不会派发正文，取消的原输入不进入后续模型历史', async (t) => {
  const entered = Promise.withResolvers<void>();
  const f = await fixture(t, async function* (request) {
    if (request.contextSummary) {
      entered.resolve();
      if (!request.signal.aborted)
        await new Promise<void>((resolve) =>
          request.signal.addEventListener('abort', () => resolve(), { once: true }),
        );
      return;
    }
    yield { type: 'text-delta', delta: '不应执行' };
    yield { type: 'finish', finishReason: 'stop' };
  });
  await f.seed();
  await f.seed();
  const receipt = await f.commands.submit(
    {
      requestKey: 'compact-cancel',
      sourceSessionId,
      command: 'compact',
      content: '取消的正文',
    },
    connection,
  );
  await entered.promise;
  await f.commands.cancel({ requestKey: receipt.requestKey });
  const done = await f.settle(receipt);
  assert.equal(done.stage, 'cancelled');
  assert.equal(done.bodyDispatched, false);
  assert.ok(f.requests.every((request) => request.contextSummary));
  assert.ok(
    (await f.store.listMessages({ sessionId: sourceSessionId, modelHistory: true })).items.every(
      (message) => message.runId !== receipt.targetRunId,
    ),
  );
});

test('侧聊带正文引用冻结的模型回复，走现有无工具模型变体', async (t) => {
  const f = await fixture(t);
  const anchor = await f.seed('用户问题', '被询问的最新模型回复');
  const done = await f.settle(
    await f.commands.submit(
      {
        requestKey: 'side-body',
        sourceSessionId,
        command: 'side-chat',
        content: '解释这段内容',
      },
      connection,
    ),
  );
  assert.equal(done.bodyDispatched, true);
  assert.ok(f.variants.every((variant) => variant === 'side-chat'));
  const turns = await f.store.listSideChatTurns(done.targetSessionId);
  assert.equal(turns.length, 1);
  assert.equal(turns[0]!.focusMessageId, anchor.outputMessageId);
  assert.match(JSON.stringify(f.requests[0]!.messages), /被询问的最新模型回复/);
  assert.equal(f.requests[0]!.tools, undefined);
});

test('命令入口严格拒绝任务上下文与无模型正文，拒绝前不留下命令记录', async (t) => {
  const f = await fixture(t);
  await f.seed();
  const input = {
    requestKey: 'invalid',
    sourceSessionId,
    command: 'branch' as const,
    content: '正文',
  };
  await assert.rejects(f.commands.submit({ ...input, inputContext: {} } as never, connection));
  await assert.rejects(f.commands.submit(input), { code: 'model-not-configured' });
  assert.equal(await f.commands.get({ requestKey: input.requestKey }), null);
  assert.equal(f.requests.length, 0);
});

test('超长历史按有界批次推进到首次固定边界，保留最近一组问答', async (t) => {
  const f = await fixture(t, undefined, { smallBatches: true });
  for (let i = 0; i < 4; i++) await f.seed(`问题${i}`, `回答${i}`);
  const done = await f.settle(
    await f.commands.submit(
      {
        requestKey: 'compact-batches',
        sourceSessionId,
        command: 'compact',
        content: '',
      },
      connection,
    ),
  );
  assert.equal(done.stage, 'completed');
  assert.equal(done.compactionThroughSequence, 6);
  assert.equal((await f.store.getContextCompaction(sourceSessionId))?.throughSequence, 6);
  assert.ok(f.requests.length >= 3);
  assert.ok(f.requests.every((request) => request.contextSummary));
});

test('准入已提交但内存取消句柄尚未建立时，持久取消阻止一切模型请求', async (t) => {
  const release = Promise.withResolvers<void>();
  const f = await fixture(t, undefined, { pauseAdmission: release.promise });
  await f.seed();
  await f.seed();
  const submitting = f.commands.submit(
    {
      requestKey: 'cancel-admission',
      sourceSessionId,
      command: 'compact',
      content: '不要发送',
    },
    connection,
  );
  let receipt: ConversationCommandReceipt | null = null;
  for (let attempts = 0; attempts < 100; attempts++) {
    receipt = await f.commands.get({ requestKey: 'cancel-admission' });
    if (receipt?.targetRunId) break;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  assert.ok(receipt?.targetRunId);
  await f.commands.cancel({ requestKey: 'cancel-admission' });
  release.resolve();
  const done = await f.settle(await submitting);
  assert.equal(done.stage, 'cancelled');
  assert.equal(done.bodyDispatched, false);
  assert.equal(f.requests.length, 0);
});

test('两种压缩方式切换时保留最近轮次，索引从上个入口补齐常规摘要覆盖的原文', async (t) => {
  const prefs: ModelPreferences = { timeoutMs: 60_000, retryCount: 0 };
  const f = await fixture(t, undefined, { preferences: () => prefs });
  async function compact(requestKey: string, content = '') {
    const offset = f.requests.length;
    const done = await f.settle(
      await f.commands.submit(
        { sourceSessionId, requestKey, command: 'compact', content },
        connection,
      ),
    );
    assert.equal(done.stage, 'completed');
    return f.requests.slice(offset);
  }
  for (const name of ['甲', '乙', '丙', '丁'])
    await f.seed(name + '的原始问题', name + '的原始回答');
  const first = await compact('standard-default', '继续对话');
  assert.equal(first.length, 2);
  const prompt = String(first[0]!.messages[0]!.content);
  assert.match(prompt, /约 1000 字/);
  assert.match(prompt, /甲的原始问题/);
  assert.doesNotMatch(prompt, /[乙丙丁]的原始|继续对话/);
  assert.equal(first[0]!.allowToolCalls, false);
  const recent = JSON.stringify(first[1]!.messages);
  for (const name of ['乙', '丙', '丁']) {
    assert.ok(recent.includes(name + '的原始问题'));
    assert.ok(recent.includes(name + '的原始回答'));
  }
  assert.doesNotMatch(recent, /甲的原始|已发布历史归档入口/);
  assert.equal((await f.store.getContextCompaction(sourceSessionId))!.throughSequence, 2);

  prefs.contextCompactionMode = 'index';
  const indexed = await compact('first-index');
  assert.match(JSON.stringify(indexed.map((r) => r.messages)), /甲的原始问题/);
  assert.equal((await f.store.getContextCompaction(sourceSessionId))!.throughSequence, 8);

  prefs.contextCompactionMode = 'standard';
  prefs.contextCompactionKeepTurns = 1;
  await f.seed('中间的原文证据');
  await f.seed('保留的末轮');
  const standard = await compact('after-index');
  assert.equal(standard.length, 1);
  assert.match(String(standard[0]!.messages[0]!.content), /此前的历史摘要：已整理历史摘要/);
  assert.match(String(standard[0]!.messages[0]!.content), /中间的原文证据/);
  assert.doesNotMatch(String(standard[0]!.messages[0]!.content), /保留的末轮|私有归档/);

  prefs.contextCompactionMode = 'index';
  const stale = await compact('stale-head', '先回答');
  assert.equal(stale.length, 1);
  assert.match(JSON.stringify(stale[0]!.messages), /之前对话的摘要/);
  assert.doesNotMatch(JSON.stringify(stale[0]!.messages), /已发布历史归档入口/);
  const rebuilt = await compact('rebuilt-index', '再回答');
  assert.match(
    JSON.stringify(rebuilt.filter((r) => r.contextSummary).map((r) => r.messages)),
    /中间的原文证据/,
  );
  assert.match(JSON.stringify(rebuilt.at(-1)!.messages), /已发布历史归档入口/);
  assert.equal((await f.store.getMessage('seed-1-input'))!.content, '甲的原始问题');
});

test('跨模式重试沿用冻结的中断回复边界，超长批次也保护其后的原文', async (t) => {
  const prefs: ModelPreferences = {
    timeoutMs: 60_000,
    retryCount: 0,
    contextCompactionMode: 'index',
  };
  const f = await fixture(
    t,
    async function* (request) {
      if (prefs.contextCompactionMode === 'index') throw new Error('索引请求失败');
      yield { type: 'text-delta', delta: request.contextSummary ? '常规摘要' : '回答' };
      yield { type: 'finish', finishReason: 'stop' };
    },
    { preferences: () => prefs, smallBatches: true },
  );
  await f.seed('旧轮一');
  await f.seed('中断的旧轮', '局部答案', 'cancelled');
  await f.seed('受保护的最后一轮');
  const input = {
    sourceSessionId,
    requestKey: 'cross-retry',
    command: 'compact' as const,
    content: '',
  };
  const failed = await f.settle(await f.commands.submit(input, connection));
  assert.equal(failed.stage, 'failed');
  assert.equal(failed.compactionThroughSequence, 4);
  const offset = f.requests.length;
  prefs.contextCompactionMode = 'standard';
  const done = await f.settle(await f.commands.retry({ requestKey: input.requestKey }, connection));
  assert.equal(done.stage, 'completed');
  assert.equal((await f.store.getContextCompaction(sourceSessionId))!.throughSequence, 4);
  const prompt = JSON.stringify(f.requests.slice(offset).map((r) => r.messages));
  assert.match(prompt, /局部答案/);
  assert.match(prompt, /this run was interrupted/);
  assert.doesNotMatch(prompt, /受保护的最后一轮/);
});
