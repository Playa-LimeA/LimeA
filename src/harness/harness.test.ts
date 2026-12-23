import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setImmediate as tick } from 'node:timers/promises';
import type { ChildProcess } from 'node:child_process';
import test from 'node:test';
import type { ModelMessage } from 'ai';
import { z } from 'zod';
import { getOfferingsOfProvider } from '@limea/model-catalog';
import type {
  ModelDriver,
  ModelEvent,
  RunController,
  RunEvent,
  StartRun,
} from '../../out/execution/harness/index.js';
import type { ToolDefinition } from '../../out/execution/harness/ports/tool.js';
import type {
  ConversationStore,
  MessageRecord,
  SaveOutput,
} from '../../out/execution/application/ports/conversation-store.js';
import type { ChatMessage } from '../../out/execution/shared/contracts/chat.js';
import { createRunController } from '../../out/execution/harness/index.js';
import {
  createChatService,
  type ChatModelConnection,
} from '../../out/execution/application/conversations/chat-service.js';
import { createModelDriver } from '../../out/execution/backend/bootstrap/model-driver.js';
import {
  createModelDiagnosticLogger,
  withModelHttpDiagnostics,
} from '../../out/execution/backend/bootstrap/model-diagnostics.js';
import type { ModelDiagnosticLogger } from '../../out/execution/backend/bootstrap/model-diagnostics.js';
import { createModelBinding } from '../../out/execution/integrations/models/model-factory.js';
import { streamModelText } from '../../out/execution/integrations/models/text-stream.js';
import {
  createSkillTool,
  createTeamSkillTool,
} from '../../out/execution/harness/tools/builtin/skill.js';
import { applyMessageEvent } from '../../out/execution/ui/default/features/chat/message-events.js';
import { openDatabase } from '../../out/storage/infrastructure/database/open-database.js';
import {
  protocolStream,
  conversationTextMessages as textMessages,
} from '../../tests/fixtures/model-protocol-stream.ts';

const resources = resolve('src/infrastructure/database/migrations');

type OpenedDatabase = Awaited<ReturnType<typeof openDatabase>>;
// 测试断言的记录都是刚写入就读，fixture 暴露的仓储按「必存在」去掉读方法结果里的 null。
type FixtureStore = {
  [K in keyof OpenedDatabase['store']]: OpenedDatabase['store'][K] extends (
    ...args: infer A
  ) => infer R
    ? (...args: A) => Exclude<Awaited<R>, null>
    : OpenedDatabase['store'][K];
};
type FixtureDatabase = Omit<OpenedDatabase, 'store'> & { store: FixtureStore };
// 传给运行内核与应用服务的异步仓储只映射 fixture 用到的方法。
type TestStore = Pick<
  ConversationStore,
  | 'createSession'
  | 'getSession'
  | 'listSessions'
  | 'beginRun'
  | 'getRun'
  | 'getActiveRun'
  | 'saveOutput'
  | 'finishRun'
  | 'listMessages'
  | 'listOldestMessages'
  | 'getMessage'
  | 'getContextCompaction'
  | 'beginContextCompactionAttempt'
  | 'completeContextCompactionAttempt'
  | 'failContextCompactionAttempt'
  | 'saveContextCompaction'
  | 'listModelAttempts'
  | 'captureToolPolicy'
  | 'beginModelStep'
  | 'finishModelStep'
  | 'beginTool'
  | 'queueTool'
  | 'claimTool'
  | 'finishTool'
  | 'getToolExecution'
  | 'getLatestReadSnapshot'
>;
type ControllerOptions = Parameters<typeof createRunController>[0];
// 终态等待只关心两类结束事件的状态、错误码和分块投影。
type TerminalEvent = {
  type: 'run-finished' | 'run-unconfirmed';
  status?: 'completed' | 'cancelled' | 'failed';
  errorCode?: string;
  parts: ChatMessage['parts'];
};
type StreamInput = Parameters<ModelDriver['stream']>[0];
// 运行内核抛出的业务错误把错误码放在 detail.code 携带。
type HarnessFailure = Error & { code?: string; detail?: { code?: string } };

const defaults = {
  sessionId: 'session',
  requestKey: 'request',
  content: '本次输入',
  modelRef: 'test/model',
  loadHistory: async () => [],
};

test('终端摘要把 HTTP 和 SDK 的重复服务端错误合为一次，保留后续请求的新错误', () => {
  const lines: string[] = [];
  const logger = createModelDiagnosticLogger(
    ['private-key'],
    { driverId: '12345678-long-identity' },
    (line) => lines.push(line),
    'compact',
  );
  const error = Object.assign(new Error('Service is too busy private-key'), { statusCode: 503 });
  logger('http.request', { requestId: 1, method: 'POST', url: 'https://example.test/v1' });
  logger('http.response', {
    requestId: 1,
    status: 503,
    statusText: 'Service Unavailable',
    elapsedMs: 167,
  });
  for (const text of [
    '{',
    '"error":{"message":"Service is too busy private-key","code":"service_unavailable_error"}',
    '}',
  ])
    logger('http.body', { requestId: 1, text });
  logger('http.end', { requestId: 1, bytes: 100, elapsedMs: 170 });
  logger('sdk.error', { error });
  logger('sdk.part', { type: 'error', error });
  logger('sdk.close', { lastPartType: 'error' });
  assert.equal(lines.length, 3, '只显示请求、响应状态和一次服务端错误');
  const output = lines.join('\n');
  assert.match(output, /HTTP 503/);
  assert.equal(output.match(/Service is too busy/g)!.length, 1);
  assert.match(output, /service_unavailable_error/);
  assert.match(output, /12345678 \/ 请求 1/);
  assert.match(output, /\[redacted\]/);
  assert.doesNotMatch(output, /private-key|long-identity|node_modules|"stack"/);
  logger('http.request', { requestId: 2, method: 'POST', url: 'https://example.test/v1' });
  logger('http.request-error', { requestId: 2, error: new Error('socket closed') });
  logger('sdk.error', { error: new Error('socket closed') });
  assert.equal(
    lines.join('\n').match(/socket closed/g)!.length,
    1,
    '上一请求的服务端错误不能隐藏新请求的网络错误',
  );
});

test('思考参数诊断只提取控制字段，不输出消息、工具或嵌套私密字段', async () => {
  const lines: string[] = [];
  const logger = createModelDiagnosticLogger([], {}, (line) => lines.push(line), 'verbose');
  const body = JSON.stringify({
    model: 'deepseek-flash',
    reasoning_effort: 'max',
    max_tokens: 2048,
    thinking: { type: 'enabled', budget_tokens: 1024, secret: 'private-nested-value' },
    reasoning: { effort: 'max', summary: 'auto', secret: 'private-other-value' },
    output_config: { effort: 'high' },
    enable_thinking: true,
    chat_template_kwargs: { enable_thinking: true, secret: 'private-template-value' },
    messages: [{ role: 'user', content: 'private-request-prompt' }],
    tools: [{ description: 'private-tool-description' }],
    api_key: 'private-key',
  });
  const fetch = withModelHttpDiagnostics(async (_url, init) => {
    assert.equal(init?.body, body, '日志不能改写发送正文');
    return new Response('ok');
  }, logger);
  assert.equal(
    await (await fetch('https://example.test/v1', { method: 'POST', body })).text(),
    'ok',
  );
  const reasoning = lines
    .map((line) => JSON.parse(line.slice('[LimeA model-debug] '.length)))
    .find((entry) => entry.event === 'http.reasoning');
  assert.deepEqual(reasoning.detail, {
    requestId: 1,
    elapsedMs: reasoning.detail.elapsedMs,
    model: 'deepseek-flash',
    parameters: {
      reasoning_effort: 'max',
      enable_thinking: true,
      max_tokens: 2048,
      thinking: { type: 'enabled', budget_tokens: 1024 },
      reasoning: { effort: 'max', summary: 'auto' },
      output_config: { effort: 'high' },
      chat_template_kwargs: { enable_thinking: true },
    },
  });
  assert.doesNotMatch(lines.join('\n'), /private-|messages|description|api_key/);
});

test('终端思考摘要关联同一运行，区分服务端零用量与未提供用量', () => {
  const lines: string[] = [];
  const logger = createModelDiagnosticLogger(
    [],
    { runId: 'run-123456789', driverId: 'other-driver' },
    (line) => lines.push(line),
    'compact',
  );
  logger('reasoning.selection', {
    model: 'deepseek-flash',
    protocol: 'chat-completions',
    requestedLevel: 'max',
    level: 'max',
    source: 'catalog',
  });
  logger('reasoning.first-chunk', {});
  logger('reasoning.summary', {
    reasoningChunks: 0,
    reasoningCharacters: 0,
    textCharacters: 20,
    reasoningTokens: 0,
  });
  logger('reasoning.summary', {
    reasoningChunks: 2,
    reasoningCharacters: 12,
    textCharacters: 20,
    reasoningTokens: null,
  });
  assert.ok(lines.every((line) => line.includes('[运行 run-1234]')));
  assert.match(lines[0], /界面提交=max → 应用档位=max/);
  assert.match(lines[1], /已收到首个思考片段/);
  assert.match(lines[2], /收到 0 个片段 \/ 0 字符.*适配后思考用量=0 token/);
  assert.match(lines[3], /收到 2 个片段 \/ 12 字符.*适配后思考用量=未提供 token/);
});

test('HTTP 诊断逐字保留响应且不预读，跨分片脱敏，不记录请求头或消息', async () => {
  const secret = 'diagnostic-secret-key';
  const raw = `data: {"text":"中文😀 ${secret}"}\n\ndata: [DONE]\n\n`;
  const bytes = new TextEncoder().encode(raw);
  const lines: string[] = [];
  const logger = createModelDiagnosticLogger([secret], {}, (line) => lines.push(line), 'verbose');
  let offset = 0;
  let pulls = 0;
  const fetch = withModelHttpDiagnostics(
    async () =>
      new Response(
        new ReadableStream(
          {
            pull(controller) {
              pulls++;
              if (offset === bytes.length) controller.close();
              else controller.enqueue(bytes.slice(offset, ++offset));
            },
          },
          { highWaterMark: 0 },
        ),
        {
          headers: {
            'content-type': 'text/event-stream',
            'x-request-id': 'trace-id',
            'set-cookie': 'private-cookie',
          },
        },
      ),
    logger,
  );
  const response = await fetch(`https://user:private-password@example.test/v1?key=${secret}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${secret}` },
    body: 'private-request-prompt',
  });
  assert.equal(pulls, 0, '诊断不能提前拉取响应');
  assert.equal(await response.text(), raw);
  assert.equal(response.headers.get('x-request-id'), 'trace-id');
  const printed = lines.join('\n');
  assert.match(printed, /http.response/);
  assert.match(printed, /中文😀/);
  assert.match(printed, /\[redacted\]/);
  for (const privateValue of [
    secret,
    'private-password',
    'private-cookie',
    'private-request-prompt',
  ])
    assert.ok(!printed.includes(privateValue));
});

test('HTTP 诊断记录非成功响应、读取异常和取消，不改变错误与取消传播', async () => {
  // 诊断事件载荷按事件类型各不相同，这里只声明断言会用到的字段。
  const entries: { event: string; detail: { status: number; text: string; bytes: number } }[] = [];
  const diagnose: ModelDiagnosticLogger = (event, detail) =>
    entries.push({ event, detail: detail as { status: number; text: string; bytes: number } });
  const httpError = withModelHttpDiagnostics(
    async () => new Response('{"error":"invalid history"}', { status: 400 }),
    diagnose,
  );
  const response = await httpError('https://example.test/v1');
  assert.equal(response.status, 400);
  assert.equal(await response.text(), '{"error":"invalid history"}');
  assert.ok(
    entries.some(({ event, detail }) => event === 'http.response' && detail.status === 400),
  );
  assert.ok(
    entries.some(
      ({ event, detail }) => event === 'http.body' && detail.text.includes('invalid history'),
    ),
  );
  const failure = new TypeError('socket closed');
  const broken = withModelHttpDiagnostics(
    async () =>
      new Response(
        new ReadableStream({
          pull(controller) {
            controller.error(failure);
          },
        }),
      ),
    diagnose,
  );
  await assert.rejects(
    (await broken('https://example.test/v1')).text(),
    (error) => error === failure,
  );
  assert.ok(entries.some(({ event }) => event === 'http.read-error'));
  let cancelled;
  const stalled = withModelHttpDiagnostics(
    async () =>
      new Response(
        new ReadableStream({
          cancel(reason) {
            cancelled = reason;
          },
        }),
      ),
    diagnose,
  );
  await (await stalled('https://example.test/v1')).body!.cancel('stop');
  assert.equal(cancelled, 'stop');
  const unsafeLogger = withModelHttpDiagnostics(
    async () => new Response('unchanged'),
    () => {
      throw new Error('logger failed');
    },
  );
  assert.equal(await (await unsafeLogger('https://example.test/v1')).text(), 'unchanged');
});

test('原始思考统计区分字段缺失与零用量，不把原文放进统计日志', async () => {
  for (const tokens of [undefined, 0, 9]) {
    const frames = [
      { choices: [{ delta: { reasoning_content: 'private-thinking-中文🌱' } }] },
      {
        usage: {
          completion_tokens_details: tokens === undefined ? {} : { reasoning_tokens: tokens },
        },
      },
    ];
    const raw =
      frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join('') + 'data: [DONE]\n\n';
    const entries: { event: string; detail: unknown }[] = [];
    const fetch = withModelHttpDiagnostics(
      async () => new Response(raw, { headers: { 'content-type': 'text/event-stream' } }),
      (event, detail) => entries.push({ event, detail }),
    );
    assert.equal(await (await fetch('https://example.test/v1')).text(), raw);
    const summary = entries.find(({ event }) => event === 'http.reasoning-response')!
      .detail as Record<string, unknown>;
    assert.equal(summary.complete, true);
    assert.equal(summary.reasoningChunks, 1);
    assert.equal(summary.reasoningCharacters, 'private-thinking-中文🌱'.length);
    assert.equal(summary.reasoningTokens, tokens ?? null);
    assert.ok(!JSON.stringify(summary).includes('private-thinking'));
  }
});

test('原始思考统计超出日志预算时明确标记部分响应，不推断服务端零用量', async () => {
  const raw = `data: ${JSON.stringify({ choices: [{ delta: { content: 'x'.repeat(80 * 1024) } }] })}\n\n`;
  const entries: { event: string; detail: unknown }[] = [];
  const fetch = withModelHttpDiagnostics(
    async () => new Response(raw, { headers: { 'content-type': 'text/event-stream' } }),
    (event, detail) => entries.push({ event, detail }),
  );
  assert.equal(await (await fetch('https://example.test/v1')).text(), raw);
  const summary = entries.find(({ event }) => event === 'http.reasoning-response')!
    .detail as Record<string, unknown>;
  assert.equal(summary.complete, false);
  assert.equal(summary.reasoningTokens, null);
});

test('HTTP 诊断截断日志后仍然完整转发大响应', async () => {
  const raw = 'x'.repeat(128 * 1024);
  const entries: { event: string; detail: { status: number; text: string; bytes: number } }[] = [];
  const fetch = withModelHttpDiagnostics(
    async () => new Response(raw),
    (event, detail) =>
      entries.push({ event, detail: detail as { status: number; text: string; bytes: number } }),
  );
  assert.equal(await (await fetch('https://example.test/v1')).text(), raw);
  assert.ok(entries.some(({ event }) => event === 'http.body-truncated'));
  assert.equal(entries.find(({ event }) => event === 'http.end')!.detail.bytes, raw.length);
});

type FixtureContext = {
  database: FixtureDatabase;
  databasePath: string;
  store: TestStore;
  events: RunEvent[];
  create: (overrides?: Partial<ControllerOptions>) => RunController;
  terminal: () => Promise<TerminalEvent>;
};

async function fixture(action: (context: FixtureContext) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), 'limea-harness-'));
  const databasePath = join(directory, 'limea.sqlite');
  let database: OpenedDatabase | undefined;
  let runs: RunController | undefined;
  try {
    database = await openDatabase({ databasePath, migrationsDirectory: resources });
    const db = database as FixtureDatabase;
    db.store.createSession({ sessionId: 'session', title: '测试会话' });
    // 真实 SQLite 事务，接口与数据库线程公开的异步仓储一致。
    const store: TestStore = {
      createSession: async (input) => db.store.createSession(input),
      getSession: async (sessionId) => db.store.getSession(sessionId),
      listSessions: async (input) => db.store.listSessions(input),
      beginRun: async (input) => db.store.beginRun(input),
      getRun: async (runId) => db.store.getRun(runId),
      getActiveRun: async (sessionId) => db.store.getActiveRun(sessionId),
      saveOutput: async (input) => db.store.saveOutput(input),
      finishRun: async (input) => db.store.finishRun(input),
      listMessages: async (input) => db.store.listMessages(input),
      listOldestMessages: async (input) => db.store.listOldestMessages(input),
      getMessage: async (messageId) => db.store.getMessage(messageId),
      getContextCompaction: async (sessionId) => db.store.getContextCompaction(sessionId),
      beginContextCompactionAttempt: async (input) => db.store.beginContextCompactionAttempt(input),
      completeContextCompactionAttempt: async (input) =>
        db.store.completeContextCompactionAttempt(input),
      failContextCompactionAttempt: async (input) => db.store.failContextCompactionAttempt(input),
      saveContextCompaction: async (input) => db.store.saveContextCompaction(input),
      listModelAttempts: async (input) => db.store.listModelAttempts(input),
      captureToolPolicy: async (input) => db.store.captureToolPolicy(input),
      beginModelStep: async (input) => db.store.beginModelStep(input),
      finishModelStep: async (stepId) => db.store.finishModelStep(stepId),
      beginTool: async (input) => db.store.beginTool(input),
      queueTool: async (input) => db.store.queueTool(input),
      claimTool: async (executionId) => db.store.claimTool(executionId),
      finishTool: async (input) => db.store.finishTool(input),
      getToolExecution: async (executionId) => db.store.getToolExecution(executionId),
      getLatestReadSnapshot: async (input) => db.store.getLatestReadSnapshot(input),
    };
    const events: RunEvent[] = [];
    const terminals: PromiseWithResolvers<TerminalEvent>[] = [];
    const create = (overrides: Partial<ControllerOptions> = {}) => {
      runs = createRunController({
        store,
        emit(event) {
          events.push(event);
          if (event.type === 'run-finished' || event.type === 'run-unconfirmed')
            for (const waiter of terminals.splice(0)) waiter.resolve(event);
        },
        ...overrides,
      });
      return runs;
    };
    await action({
      database: db,
      databasePath,
      store,
      events,
      create,
      terminal: () => {
        const existing = events.findLast(
          (event) => event.type === 'run-finished' || event.type === 'run-unconfirmed',
        ) as TerminalEvent | undefined;
        if (existing) return Promise.resolve(existing);
        const pending = Promise.withResolvers<TerminalEvent>();
        terminals.push(pending);
        return pending.promise;
      },
    });
  } finally {
    await runs?.dispose().catch(() => {});
    database?.close();
    assert.ok(resolve(directory).startsWith(resolve(join(tmpdir(), 'limea-harness-'))));
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

function streaming(onStart: (input: StreamInput) => void = () => {}) {
  const gate = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<StreamInput>();
  const model: ModelDriver = {
    async *stream(input) {
      onStart(input);
      entered.resolve(input);
      yield { type: 'text-delta', delta: '部分回答' };
      if (!input.signal.aborted) await Promise.race([gate.promise, once(input.signal, 'abort')]);
      if (input.signal.aborted) yield { type: 'aborted', reason: 'cancelled' };
      else {
        yield { type: 'text-delta', delta: '。完成' };
        yield { type: 'finish' };
      }
    },
  };
  return { model, entered: entered.promise, finish: gate.resolve };
}

async function savedTurn(
  store: TestStore,
  sessionId: string,
  index: number | string,
  content: string,
  answer: string,
  status: 'completed' | 'cancelled' | 'failed' = 'completed',
) {
  const runId = `${sessionId}-${index}`;
  await store.beginRun({
    sessionId,
    runId,
    requestKey: runId,
    inputMessageId: `${runId}-input`,
    outputMessageId: `${runId}-output`,
    content,
    modelRef: 'test/model',
  });
  await store.finishRun({ runId, revision: 1, content: answer, status });
}

test('输入和运行先提交，完成事件发布前终态与正文已持久化', { timeout: 5000 }, async () => {
  await fixture(async ({ database, store, create, terminal, events }) => {
    const model = streaming(({ messages }) => {
      const page = database.store.listMessages({ sessionId: 'session' });
      assert.equal(page.items.length, 2);
      assert.equal(database.store.getRun(page.items[0].runId).status, 'running');
      assert.equal(database.store.getMessage(page.items[0].messageId).content, '本次输入');
      assert.deepEqual(messages, [
        { role: 'assistant', content: '此前回答' },
        { role: 'user', content: '本次输入' },
      ]);
    });
    let terminalSnapshot: { status: string; content: string } | undefined;
    const runs = create({
      emit(event) {
        if (event.type === 'run-finished') {
          terminalSnapshot = {
            status: database.store.getRun(event.runId).status,
            content: database.store.getMessage(event.messageId).content,
          };
        }
        events.push(event);
      },
    });
    const run = await runs.start({
      ...defaults,
      loadHistory: async () => [{ role: 'assistant', content: '此前回答' }],
      model: model.model,
    });
    await model.entered;
    model.finish();
    // dispose 在终态真正结束后调用，避免把正常完成变成关闭取消。
    while (!events.some((event) => event.type === 'run-finished')) await tick();
    assert.equal((await terminal()).status, 'completed');
    assert.deepEqual(terminalSnapshot, { status: 'completed', content: '部分回答。完成' });
    assert.equal((await store.getRun(run.runId))!.status, 'completed');
    assert.deepEqual(
      events.filter((event) => event.type === 'output-delta').map((event) => event.offset),
      [0, 4],
    );
    await runs.dispose();
  });
});

test('同会话请求并发去重，运行中与完成后的重试都不再次调用模型', { timeout: 5000 }, async () => {
  await fixture(async ({ create, terminal, database }) => {
    let calls = 0;
    const model = streaming(() => calls++);
    const runs = create();
    const input = { ...defaults, model: model.model };
    const [left, right] = await Promise.all([runs.start(input), runs.start(input)]);
    await model.entered;
    assert.equal(left.runId, right.runId);
    await assert.rejects(
      runs.start({ ...input, requestKey: 'another' }),
      (error) => (error as HarnessFailure).detail!.code === 'session-busy',
    );
    await assert.rejects(
      runs.start({ ...input, content: '不同输入' }),
      (error) => (error as HarnessFailure).detail!.code === 'request-key-conflict',
    );
    model.finish();
    await terminal();
    const again = await runs.start(input);
    assert.equal(again.status, 'completed');
    assert.equal(calls, 1);
    assert.equal(database.store.listMessages({ sessionId: 'session' }).items.length, 2);
  });
});

test('不同会话可以同时运行，取消只影响目标会话并保存部分正文', { timeout: 5000 }, async () => {
  await fixture(async ({ create, terminal, database }) => {
    database.store.createSession({ sessionId: 'other', title: '另一个会话' });
    const first = streaming();
    const second = streaming();
    const runs = create();
    const left = await runs.start({ ...defaults, model: first.model });
    const right = await runs.start({ ...defaults, sessionId: 'other', model: second.model });
    await Promise.all([first.entered, second.entered]);
    assert.equal(runs.cancel(left.runId), true);
    const stopped = await terminal();
    assert.equal(stopped.status, 'cancelled');
    assert.equal(database.store.getMessage(left.outputMessageId).content, '部分回答');
    assert.equal(database.store.getRun(right.runId).status, 'running');
    second.finish();
    await runs.dispose();
    assert.notEqual(database.store.getRun(right.runId).status, 'running');
    assert.equal(runs.cancel('missing'), false);
  });
});

for (const [name, tail, expected] of [
  ['供应商错误', { type: 'error', code: 'api-error' }, 'api-error'],
  ['超时', { type: 'aborted', reason: 'timeout' }, 'model-timeout'],
  ['缺少终态的断流', null, 'invalid-response'],
  ['上游中断结束原因', { type: 'finish', finishReason: 'interrupted' }, 'invalid-response'],
] as [string, ModelEvent | null, string][]) {
  test(`${name}保存失败状态及部分输出`, { timeout: 5000 }, async () => {
    await fixture(async ({ create, terminal, database }) => {
      const runs = create();
      const run = await runs.start({
        ...defaults,
        model: {
          async *stream() {
            yield { type: 'text-delta', delta: '已收到' };
            if (tail) yield tail;
          },
        },
      });
      const result = await terminal();
      assert.equal(result.status, 'failed');
      assert.equal(result.errorCode, expected);
      assert.equal(database.store.getRun(run.runId).errorCode, expected);
      assert.equal(database.store.getMessage(run.outputMessageId).content, '已收到');
      assert.equal(database.store.getMessage(run.outputMessageId).status, 'interrupted');
    });
  });
}

for (const phase of ['afterStep', 'beforeComplete', 'interactionPolicy', 'prepareModel'] as const) {
  test(
    `模型完成后的 ${phase} 异常必须持久记录失败，不能沿用本步成功`,
    { timeout: 5000 },
    async () => {
      await fixture(async ({ create, terminal, database, store }) => {
        let requests = 0,
          policyReads = 0;
        let submitted: { status: string; errorCode?: string } | undefined;
        const failure = () => {
          throw new Error('post-step-private-detail');
        };
        const model: ModelDriver = {
          async *stream() {
            requests++;
            yield { type: 'text-delta', delta: '已生成的正文' };
            yield { type: 'finish' };
          },
        };
        const runs = create({
          store: {
            ...store,
            async finishRun(input) {
              submitted = input;
              return store.finishRun(input);
            },
          },
          coordination: {
            async started() {},
            permits: () => true,
            async beforeStep() {
              return [];
            },
            async afterStep() {
              if (phase === 'afterStep') failure();
            },
            async beforeComplete() {
              if (phase === 'beforeComplete') failure();
              return phase === 'prepareModel';
            },
            async finishing() {},
          },
          ...(phase === 'interactionPolicy'
            ? {
                tools: {
                  definitions: [],
                  store,
                  async interactionPolicy() {
                    if (++policyReads === 2) failure();
                    return null;
                  },
                },
              }
            : {}),
        });
        const run = await runs.start({
          ...defaults,
          model,
          ...(phase === 'prepareModel'
            ? {
                prepareModel: async (_id: string, _plan: unknown, ordinal?: number) => {
                  if (ordinal === 1) failure();
                  return model;
                },
              }
            : {}),
        });
        const ended = await terminal();
        assert.deepEqual(
          submitted && { status: submitted.status, errorCode: submitted.errorCode },
          {
            status: 'failed',
            errorCode: 'request-failed',
          },
        );
        assert.equal(ended.type, 'run-finished');
        assert.equal(ended.status, 'failed');
        assert.equal(ended.errorCode, 'request-failed');
        const saved = database.store.getRun(run.runId);
        assert.equal(saved.status, 'failed');
        assert.equal(saved.errorCode, 'request-failed');
        const message = database.store.getMessage(run.outputMessageId);
        assert.equal(message.status, 'interrupted');
        assert.equal(message.content, '已生成的正文');
        assert.equal(message.parts[0]!.state, 'complete');
        assert.equal(requests, 1);
      });
    },
  );
}

test(
  '工作模式在交互要求和新输入下可连续续答，保留每步正文与补充输入的顺序',
  { timeout: 5000 },
  async () => {
    await fixture(async ({ create, store, terminal }) => {
      const requests: ModelMessage[][] = [];
      const runs = create({
        tools: {
          store,
          definitions: [
            {
              name: 'Glob',
              description: '首步交互',
              inputSchema: z.object({}),
              execute: async () => assert.fail('模型本步未调用工具'),
            },
          ],
          // 首次请求期间交互已经关闭，本步仍需按开始时的策略续答。
          async interactionPolicy() {
            return requests.length
              ? null
              : {
                  revision: 'first',
                  toolNames: ['Glob'],
                  required: true,
                  instruction: '请查找文件',
                };
          },
        },
        coordination: {
          async started() {},
          permits: () => true,
          async beforeStep() {
            return requests.length === 2 ? [{ role: 'user', content: '补充输入' }] : [];
          },
          async afterStep() {},
          async beforeComplete() {
            return requests.length === 2;
          },
          async finishing() {},
        },
      });
      await runs.start({
        ...defaults,
        workspaceRoot: process.cwd(),
        model: {
          toolsSupported: true,
          async *stream(input) {
            requests.push([...input.messages]);
            yield { type: 'text-delta', delta: '回复' + requests.length };
            yield { type: 'finish' };
          },
        },
      });
      assert.equal((await terminal()).status, 'completed');
      const initial = { role: 'user', content: defaults.content };
      const first = { role: 'assistant', content: '回复1' };
      assert.deepEqual(requests, [
        [initial],
        [initial, first],
        [
          initial,
          first,
          { role: 'assistant', content: '回复2' },
          { role: 'user', content: '补充输入' },
        ],
      ]);
    });
  },
);

test('本步完成检查点期间取消，不进入步骤后处理或整轮完成决策', { timeout: 5000 }, async () => {
  await fixture(async ({ create, terminal, database, store }) => {
    let afterSteps = 0,
      completions = 0,
      requests = 0;
    const runs = create({
      store: {
        ...store,
        async saveOutput(input) {
          const saved = await store.saveOutput(input);
          if (input.parts?.some((part) => part.kind === 'text' && part.state === 'complete'))
            runs.cancel(input.runId);
          return saved;
        },
      },
      coordination: {
        async started() {},
        permits: () => true,
        async beforeStep() {
          return [];
        },
        async afterStep() {
          afterSteps++;
        },
        async beforeComplete() {
          completions++;
          return false;
        },
        async finishing() {},
      },
    });
    const run = await runs.start({
      ...defaults,
      model: {
        async *stream() {
          requests++;
          yield { type: 'text-delta', delta: '已结束的分块' };
          yield { type: 'finish' };
        },
      },
    });
    const ended = await terminal();
    assert.equal(ended.status, 'cancelled');
    assert.equal(ended.errorCode, undefined);
    assert.equal(database.store.getRun(run.runId).status, 'cancelled');
    assert.equal(database.store.getRun(run.runId).errorCode, null);
    assert.equal(database.store.getMessage(run.outputMessageId).content, '已结束的分块');
    assert.equal(afterSteps, 0);
    assert.equal(completions, 0);
    assert.equal(requests, 1);
  });
});

test('工具已确认后下一步模型准备失败，保留成功事实且不重放工具', { timeout: 5000 }, async () => {
  await fixture(async ({ create, terminal, database, store }) => {
    let executions = 0,
      requests = 0,
      preparations = 0;
    const glob: ToolDefinition = {
      name: 'Glob',
      description: 'Lookup',
      inputSchema: z.object({ pattern: z.string() }),
      async execute() {
        executions++;
        return {
          type: 'glob',
          rootPath: '/',
          files: [],
          visitedEntries: 0,
          matchedFiles: 0,
          scanComplete: true,
          truncated: false,
          truncationReason: null,
        };
      },
    };
    const model: ModelDriver = {
      toolsSupported: true,
      async *stream() {
        requests++;
        yield { type: 'text-delta', delta: '先查找文件。' };
        yield { type: 'tool-call', id: 'lookup', name: 'Glob', input: { pattern: '*.ts' } };
        yield { type: 'finish', toolCalls: true, finishReason: 'tool-calls' };
      },
    };
    const runs = create({ tools: { definitions: [glob], store } });
    const run = await runs.start({
      ...defaults,
      model,
      workspaceRoot: process.cwd(),
      async prepareModel() {
        if (++preparations > 1) throw new Error('next-model-preparation-failed');
        return model;
      },
    });
    const ended = await terminal();
    assert.equal(ended.status, 'failed');
    assert.equal(ended.errorCode, 'request-failed');
    assert.equal(database.store.getRun(run.runId).status, 'failed');
    const message = database.store.getMessage(run.outputMessageId);
    assert.equal(message.status, 'interrupted');
    assert.equal(message.content, '先查找文件。');
    const tool = message.parts.find((part) => part.kind === 'tool')!.tool!;
    assert.equal(tool.status, 'succeeded');
    assert.equal(database.store.getToolExecution(tool.executionId).status, 'succeeded');
    assert.equal(executions, 1);
    assert.equal(requests, 1);
    assert.equal(preparations, 2);
  });
});

test('模型抛出原始异常只发布安全错误码，输出上限按 UTF-8 字节执行', { timeout: 5000 }, async () => {
  await fixture(async ({ create, terminal, database }) => {
    const runs = create();
    const secret = 'secret-test-token';
    const first = await runs.start({
      ...defaults,
      model: {
        async *stream() {
          yield* [];
          throw new Error(secret);
        },
      },
    });
    assert.equal((await terminal()).errorCode, 'request-failed');
    assert.equal(database.store.getRun(first.runId).errorCode!.includes(secret), false);
    const second = await runs.start({
      ...defaults,
      requestKey: 'large',
      model: {
        async *stream() {
          yield { type: 'text-delta', delta: '中文'.repeat(174762) };
          yield { type: 'text-delta', delta: '超限' };
          assert.fail('超过上限后不得继续消费');
        },
      },
    });
    await tick();
    await runs.dispose();
    const record = database.store.getRun(second.runId);
    assert.equal(record.status, 'failed');
    assert.equal(record.errorCode, 'model-output-too-large');
    assert.ok(
      Buffer.byteLength(database.store.getMessage(second.outputMessageId).content) <= 1048576,
    );
  });
});

test('输入提交失败不启动模型，历史读取失败也不启动模型', { timeout: 5000 }, async () => {
  await fixture(async ({ create, terminal, store, database }) => {
    let calls = 0;
    const model: ModelDriver = {
      async *stream() {
        calls++;
        yield { type: 'finish' };
      },
    };
    const failure = new Error('写入失败');
    const runs = create({
      store: {
        ...store,
        async beginRun() {
          throw failure;
        },
      },
    });
    await assert.rejects(runs.start({ ...defaults, model }), failure);
    assert.equal(database.store.listMessages({ sessionId: 'session' }).items.length, 0);
    await runs.dispose();
    const next = create();
    await next.start({
      ...defaults,
      model,
      loadHistory: async () => {
        throw failure;
      },
    });
    assert.equal((await terminal()).errorCode, 'conversation-storage-failed');
    assert.equal(calls, 0);
  });
});

test('输出快照保存失败会停止模型，恢复写入后以失败终态收尾', { timeout: 5000 }, async () => {
  await fixture(async ({ create, terminal, store, database }) => {
    const saved = Promise.withResolvers<void>();
    const model = streaming();
    const runs = create({
      store: {
        ...store,
        async saveOutput() {
          saved.resolve();
          throw new Error('磁盘已满');
        },
      },
    });
    const run = await runs.start({ ...defaults, model: model.model });
    const input = await model.entered;
    await saved.promise;
    const result = await terminal();
    assert.equal(input.signal.aborted, true);
    assert.equal(result.status, 'failed');
    assert.equal(result.errorCode, 'conversation-storage-failed');
    assert.equal(database.store.getMessage(run.outputMessageId).content, '部分回答');
  });
});

test('快照已提交但回执失败，使用更高版本保存最后内容与失败状态', { timeout: 5000 }, async () => {
  await fixture(async ({ create, terminal, store, database }) => {
    const saved = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const model = streaming();
    const runs = create({
      store: {
        ...store,
        async saveOutput(input) {
          await store.saveOutput(input);
          saved.resolve();
          await release.promise;
          throw new Error('回执丢失');
        },
      },
    });
    const run = await runs.start({ ...defaults, model: model.model });
    await saved.promise;
    model.finish();
    await tick();
    release.resolve();
    const result = await terminal();
    assert.equal(result.type, 'run-finished');
    assert.equal(result.status, 'failed');
    assert.equal(result.errorCode, 'conversation-storage-failed');
    assert.equal(database.store.getMessage(run.outputMessageId).content, '部分回答。完成');
    assert.equal(database.store.getMessage(run.outputMessageId).revision, 2);
  });
});

test('终态已提交但回执失败仍报告未确认，重试只返回已保存结果', { timeout: 5000 }, async () => {
  await fixture(async ({ create, terminal, store, database }) => {
    let calls = 0;
    const input: StartRun = {
      ...defaults,
      model: {
        async *stream() {
          calls++;
          yield { type: 'text-delta', delta: '完成' };
          yield { type: 'finish' };
        },
      },
    };
    const runs = create({
      store: {
        ...store,
        async finishRun(value) {
          await store.finishRun(value);
          throw new Error('回执丢失');
        },
      },
    });
    const run = await runs.start(input);
    assert.equal((await terminal()).type, 'run-unconfirmed');
    assert.equal(database.store.getRun(run.runId).status, 'completed');
    assert.equal((await runs.start(input)).status, 'completed');
    assert.equal(calls, 1);
    await assert.rejects(runs.dispose(), { code: 'conversation-storage-failed' });
  });
});

for (const committed of [false, true]) {
  test(
    `终态${committed ? '已提交但回执失败' : '未提交'}后只核对旧请求，拒绝新请求且不重跑模型`,
    { timeout: 5000 },
    async () => {
      await fixture(async ({ create, terminal, database, store }) => {
        database.store.createSession({ sessionId: 'other', title: '无未确认状态的另一会话' });
        let calls = 0;
        const input: StartRun = {
          ...defaults,
          model: {
            async *stream() {
              calls++;
              yield { type: 'text-delta', delta: '已持久正文' };
              yield { type: 'finish' };
            },
          },
        };
        const runs = create({
          store: {
            ...store,
            async finishRun(value) {
              if (committed) await store.finishRun(value);
              throw new Error('终态存储回执不可确认');
            },
          },
        });
        const started = await runs.start(input);
        assert.equal((await terminal()).type, 'run-unconfirmed');
        assert.equal(database.store.getMessage(started.outputMessageId).content, '已持久正文');
        for (const sessionId of ['session', 'other']) {
          await assert.rejects(
            runs.start({ ...input, sessionId, requestKey: `new-${sessionId}` }),
            (error) =>
              ((error as HarnessFailure).code ?? (error as HarnessFailure).detail?.code) ===
              'conversation-storage-failed',
          );
        }
        assert.equal(database.store.listMessages({ sessionId: 'session' }).items.length, 2);
        assert.equal(database.store.listMessages({ sessionId: 'other' }).items.length, 0);
        assert.equal(database.store.getActiveRun('other'), null);
        const repeated = await runs.start(input);
        assert.equal(repeated.runId, started.runId);
        assert.equal(repeated.status, committed ? 'completed' : 'running');
        assert.equal(calls, 1, '只核对已有事实；未确认运行或新请求均不能自动发模型');
        await assert.rejects(runs.dispose(), { code: 'conversation-storage-failed' });
      });
    },
  );
}

test('慢存储最多一个在途快照，结束等待它落库并保存最新完整内容', { timeout: 5000 }, async () => {
  await fixture(async ({ create, terminal, store, database }) => {
    const written = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let calls = 0;
    let inFlight = 0;
    const model = streaming();
    const runs = create({
      store: {
        ...store,
        async saveOutput(input) {
          calls++;
          assert.equal(++inFlight, 1);
          if (calls === 1) {
            written.resolve();
            await release.promise;
          }
          const result = await store.saveOutput(input);
          inFlight--;
          return result;
        },
      },
    });
    const run = await runs.start({ ...defaults, model: model.model });
    await written.promise;
    model.finish();
    await tick();
    assert.equal(database.store.getRun(run.runId).status, 'running');
    release.resolve();
    assert.equal((await terminal()).status, 'completed');
    assert.equal(database.store.getMessage(run.outputMessageId).content, '部分回答。完成');
    assert.equal(calls, 2);
  });
});

test('终态写失败发布未确认事件，不伪报完成，也不重放已有 running', { timeout: 5000 }, async () => {
  await fixture(async ({ create, terminal, store, database, events }) => {
    let calls = 0;
    const input: StartRun = {
      ...defaults,
      model: {
        async *stream() {
          calls++;
          yield { type: 'text-delta', delta: '输出' };
          yield { type: 'finish' };
        },
      },
    };
    const runs = create({
      store: {
        ...store,
        async finishRun() {
          throw new Error('终态写入失败');
        },
      },
    });
    const run = await runs.start(input);
    assert.equal((await terminal()).type, 'run-unconfirmed');
    assert.equal(database.store.getRun(run.runId).status, 'running');
    assert.equal(database.store.getMessage(run.outputMessageId).content, '输出');
    assert.equal(
      events.some((event) => event.type === 'run-finished'),
      false,
    );
    assert.equal((await runs.start(input)).runId, run.runId);
    assert.equal(calls, 1);
    await assert.rejects(runs.dispose(), { code: 'conversation-storage-failed' });
  });
});

test(
  '关闭覆盖在途准入，等待持久化取消且不发模型请求，重复关闭共享同一结果',
  { timeout: 5000 },
  async () => {
    await fixture(async ({ create, store, database }) => {
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      let calls = 0;
      const runs = create({
        store: {
          ...store,
          async beginRun(input) {
            entered.resolve();
            await release.promise;
            return store.beginRun(input);
          },
        },
      });
      const starting = runs.start({
        ...defaults,
        model: {
          async *stream() {
            calls++;
            yield { type: 'finish' };
          },
        },
      });
      await entered.promise;
      const stopping = runs.dispose();
      assert.equal(runs.dispose(), stopping);
      let settled = false;
      void stopping.then(() => {
        settled = true;
      });
      await tick();
      assert.equal(settled, false);
      release.resolve();
      const run = await starting;
      await stopping;
      assert.equal(database.store.getRun(run.runId).status, 'cancelled');
      assert.equal(calls, 0);
      await assert.rejects(runs.start({ ...defaults, model: streaming().model }), {
        code: 'harness-closed',
      });
    });
  },
);

test('关闭取消活动模型，最后的数据库写入结束前不完成关闭', { timeout: 5000 }, async () => {
  await fixture(async ({ create, store, database }) => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const model = streaming();
    const runs = create({
      store: {
        ...store,
        async finishRun(input) {
          entered.resolve();
          await release.promise;
          return store.finishRun(input);
        },
      },
    });
    const run = await runs.start({ ...defaults, model: model.model });
    await model.entered;
    await tick();
    const stopping = runs.dispose();
    let stopped = false;
    void stopping.then(() => {
      stopped = true;
    });
    await entered.promise;
    assert.equal(stopped, false);
    assert.equal(database.store.getRun(run.runId).status, 'running');
    release.resolve();
    await stopping;
    assert.equal(database.store.getRun(run.runId).status, 'cancelled');
    assert.equal(database.store.getMessage(run.outputMessageId).content, '部分回答');
  });
});

test('界面订阅方异常不改变数据库终态或阻止内核收尾', { timeout: 5000 }, async () => {
  await fixture(async ({ create, database }) => {
    const ended = Promise.withResolvers<void>();
    const runs = create({
      emit(event) {
        if (event.type === 'run-finished') ended.resolve();
        throw new Error('界面断开');
      },
    });
    const run = await runs.start({
      ...defaults,
      model: {
        async *stream() {
          yield { type: 'text-delta', delta: '完成' };
          yield { type: 'finish' };
        },
      },
    });
    await ended.promise;
    await runs.dispose();
    assert.equal(database.store.getRun(run.runId).status, 'completed');
  });
});

test(
  '应用服务沿用真实仓储，下一轮历史排除当前输入且重复请求不重跑',
  { timeout: 5000 },
  async () => {
    await fixture(async ({ create, store, database, events }) => {
      const contexts: (readonly ModelMessage[])[] = [];
      const runs = create();
      const service = createChatService({
        conversations: store as ConversationStore,
        runs,
        createModelDriver: () => ({
          async *stream(input) {
            contexts.push(input.messages);
            yield { type: 'text-delta', delta: '回答' };
            yield { type: 'finish' };
          },
        }),
      });
      const connection = { offeringId: 'test/model', apiKey: 'fake' };
      const first = await service.startRun(
        { sessionId: null, requestKey: 'one', content: '第一问' },
        connection,
      );
      while (
        !events.some((event) => event.runId === first.run.runId && event.type === 'run-finished')
      )
        await tick();
      const secondInput = {
        sessionId: first.session.sessionId,
        requestKey: 'two',
        content: '第二问',
      };
      const second = await service.startRun(secondInput, connection);
      while (
        !events.some((event) => event.runId === second.run.runId && event.type === 'run-finished')
      )
        await tick();
      assert.deepEqual(contexts, [
        [{ role: 'user', content: '第一问' }],
        [
          { role: 'user', content: '第一问' },
          { role: 'assistant', content: '回答' },
          { role: 'user', content: '第二问' },
        ],
      ]);
      const repeated = await service.startRun(secondInput, connection);
      assert.equal(repeated.run.runId, second.run.runId);
      assert.equal(contexts.length, 2);
      assert.equal(database.store.getMessage(second.run.outputMessageId).content, '回答');
      await service.dispose();
      await assert.rejects(service.startRun(secondInput, connection), {
        code: 'chat-service-closed',
      });
    });
  },
);

test('应用服务关闭等待尚在读取的请求，不在内核关闭后准入新运行', { timeout: 5000 }, async () => {
  await fixture(async ({ create, store, database }) => {
    const reading = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const runs = create();
    let calls = 0;
    const service = createChatService({
      conversations: {
        ...store,
        async getSession(input) {
          reading.resolve();
          await release.promise;
          return store.getSession(input);
        },
      } as ConversationStore,
      runs,
      createModelDriver: () => ({
        async *stream() {
          calls++;
          yield { type: 'finish' };
        },
      }),
    });
    const starting = service.startRun(
      { sessionId: 'session', requestKey: 'read', content: '输入' },
      { offeringId: 'test/model', apiKey: 'fake' },
    );
    const rejected = assert.rejects(starting, { code: 'chat-service-closed' });
    await reading.promise;
    const stopping = service.dispose();
    assert.equal(service.dispose(), stopping);
    let stopped = false;
    void stopping.then(() => {
      stopped = true;
    });
    await tick();
    assert.equal(stopped, false);
    release.resolve();
    await Promise.all([rejected, stopping]);
    assert.equal(calls, 0);
    assert.equal(database.store.listMessages({ sessionId: 'session' }).items.length, 0);
  });
});

for (const [name, tail, state, code] of [
  ['供应商错误', { type: 'error', code: 'api-error' }, 'failed', 'api-error'],
  ['取消', { type: 'aborted', reason: 'cancelled' }, 'cancelled', undefined],
  ['断流', null, 'failed', 'invalid-response'],
] as [string, ModelEvent | null, string, string | undefined][]) {
  test(
    `推理未结束时${name}，已完成正文与部分推理保留独立身份和终态`,
    { timeout: 5000 },
    async () => {
      await fixture(async ({ create, terminal, database, events }) => {
        const runs = create();
        const run = await runs.start({
          ...defaults,
          model: {
            async *stream() {
              yield { type: 'text-start', id: 'text' };
              yield { type: 'text-delta', id: 'text', delta: '已收到正文' };
              yield { type: 'text-end', id: 'text' };
              yield { type: 'reasoning-start', id: 'reasoning' };
              yield { type: 'reasoning-delta', id: 'reasoning', delta: '正在核实🌱' };
              if (tail) yield tail;
            },
          },
        });
        const ended = await terminal();
        assert.equal(ended.status, state === 'cancelled' ? 'cancelled' : 'failed');
        assert.equal(ended.errorCode, code);
        const message = database.store.getMessage(run.outputMessageId);
        assert.equal(message.status, 'interrupted');
        assert.equal(message.content, '已收到正文');
        assert.deepEqual(
          message.parts.map(({ kind, text, state: savedState }) => [kind, text, savedState]),
          [
            ['text', '已收到正文', 'complete'],
            ['reasoning', '正在核实🌱', state],
          ],
        );
        assert.deepEqual(ended.parts, message.parts);
        assert.deepEqual(
          events.filter((event) => event.type === 'part-ended').map(({ part }) => part.partId),
          message.parts.map(({ partId }) => partId),
        );
        assert.ok(message.parts.every(({ startedAt, endedAt }) => endedAt! >= startedAt));
      });
    },
  );
}

test(
  '非法并行分块在写快照前安全失败，保留已收到的推理且不发布后续正文',
  { timeout: 5000 },
  async () => {
    await fixture(async ({ create, terminal, database, events }) => {
      let modelSignal: AbortSignal | undefined;
      const runs = create();
      const run = await runs.start({
        ...defaults,
        model: {
          async *stream({ signal }) {
            modelSignal = signal;
            yield { type: 'reasoning-start', id: 'vendor-private-reason-id' };
            yield { type: 'reasoning-delta', id: 'vendor-private-reason-id', delta: '已收到推理' };
            yield { type: 'text-start', id: 'vendor-private-text-id' };
            assert.fail('未结束推理时的新分块必须被拒绝');
          },
        },
      });
      const ended = await terminal();
      assert.equal(ended.status, 'failed');
      assert.equal(modelSignal!.aborted, true);
      const saved = database.store.getMessage(run.outputMessageId);
      assert.equal(saved.content, '');
      assert.deepEqual(
        saved.parts.map(({ kind, text, state }) => [kind, text, state]),
        [['reasoning', '已收到推理', 'failed']],
      );
      assert.equal(events.filter((event) => event.type === 'part-started').length, 1);
      assert.equal(
        events.some((event) => event.type === 'output-delta'),
        false,
      );
      assert.ok(!JSON.stringify(events).includes('vendor-private-reason-id'));
      assert.ok(!JSON.stringify(events).includes('vendor-private-text-id'));
    });
  },
);

test('推理与正文共用 UTF-8 预算，超限分块显式截断且不伪报完成', { timeout: 5000 }, async () => {
  await fixture(async ({ create, terminal, database, events }) => {
    const reason = '中'.repeat(300000);
    const answer = 'a'.repeat(148570);
    const expected = `${answer}🌱`;
    const runs = create();
    const run = await runs.start({
      ...defaults,
      model: {
        async *stream() {
          yield { type: 'reasoning-start', id: 'reason' };
          yield { type: 'reasoning-delta', id: 'reason', delta: reason };
          yield { type: 'reasoning-end', id: 'reason' };
          yield { type: 'text-start', id: 'answer' };
          yield { type: 'text-delta', id: 'answer', delta: answer };
          yield { type: 'text-delta', id: 'answer', delta: '🌱中尾' };
          assert.fail('预算截断后不能继续消费模型');
        },
      },
    });
    const ended = await terminal();
    assert.equal(ended.status, 'failed');
    assert.equal(ended.errorCode, 'model-output-too-large');
    const saved = database.store.getMessage(run.outputMessageId);
    assert.equal(saved.content, expected);
    assert.deepEqual(
      saved.parts.map(({ kind, text, state }) => [kind, text, state]),
      [
        ['reasoning', reason, 'complete'],
        ['text', expected, 'truncated'],
      ],
    );
    assert.equal(
      saved.parts.reduce((total, { text }) => total + Buffer.byteLength(text, 'utf8'), 0),
      1048574,
    );
    assert.equal(saved.parts[1].text.endsWith('🌱'), true, '保留预算内完整的多字节字符');
    assert.ok(!JSON.stringify(events).includes('尾'), '超出预算的后缀不进入投影事件');
    assert.equal(saved.content.includes('\uFFFD'), false, '不截断 UTF-8 字符产生替换符');
    assert.deepEqual(ended.parts, saved.parts);
    assert.ok(saved.parts[1].endedAt! >= saved.parts[1].startedAt);
  });
});

test(
  '推理和正文跨增量代理项在周期快照后仍组合为完整字符，不丢字或保存半字符',
  { timeout: 5000 },
  async () => {
    await fixture(async ({ create, terminal, store, database, events }) => {
      const reasonSaved = Promise.withResolvers<MessageRecord>();
      const textSaved = Promise.withResolvers<MessageRecord>();
      const continueReason = Promise.withResolvers<void>();
      const continueText = Promise.withResolvers<void>();
      const snapshots: MessageRecord[] = [];
      const runs = create({
        store: {
          ...store,
          async saveOutput(input) {
            const result = await store.saveOutput(input);
            const message = (await store.getMessage(result.messageId))!;
            snapshots.push(message);
            const tail = message.parts.at(-1)!;
            if (tail.kind === 'reasoning' && tail.text === '推理前缀') reasonSaved.resolve(message);
            if (tail.kind === 'text' && tail.text === '正文前缀') textSaved.resolve(message);
            return result;
          },
        },
      });
      const run = await runs.start({
        ...defaults,
        model: {
          async *stream() {
            yield { type: 'reasoning-start', id: 'reason' };
            yield { type: 'reasoning-delta', id: 'reason', delta: '推理前缀' };
            yield { type: 'reasoning-delta', id: 'reason', delta: '\ud83c' };
            await continueReason.promise;
            yield { type: 'reasoning-delta', id: 'reason', delta: '\udf31' };
            yield { type: 'reasoning-end', id: 'reason' };
            yield { type: 'text-start', id: 'text' };
            yield { type: 'text-delta', id: 'text', delta: '正文前缀' };
            yield { type: 'text-delta', id: 'text', delta: '\ud83c' };
            await continueText.promise;
            yield { type: 'text-delta', id: 'text', delta: '\udf31' };
            yield { type: 'text-end', id: 'text' };
            yield { type: 'finish' };
          },
        },
      });
      const first = await reasonSaved.promise;
      assert.equal(first.content, '');
      assert.equal(first.parts[0].text, '推理前缀');
      assert.equal(first.parts[0].state, 'streaming');
      continueReason.resolve();
      const second = await textSaved.promise;
      assert.equal(second.content, '正文前缀');
      assert.equal(second.parts[0].text, '推理前缀🌱');
      assert.equal(second.parts[1].text, '正文前缀');
      continueText.resolve();
      assert.equal((await terminal()).status, 'completed');
      const saved = database.store.getMessage(run.outputMessageId);
      assert.deepEqual(
        saved.parts.map(({ kind, text, state }) => [kind, text, state]),
        [
          ['reasoning', '推理前缀🌱', 'complete'],
          ['text', '正文前缀🌱', 'complete'],
        ],
      );
      assert.equal(saved.content, '正文前缀🌱');
      for (const message of [...snapshots, saved]) {
        assert.ok(message.parts.every(({ text }) => text.isWellFormed()));
        assert.equal(JSON.stringify(message).includes('�'), false);
      }
      assert.ok(
        events
          .filter((event) => event.type === 'part-delta' || event.type === 'output-delta')
          .every(({ delta }) => delta.isWellFormed()),
      );
    });
  },
);

test(
  '预算只剩三字节时跨增量四字节字符整体拒绝，周期快照不保留半字符',
  { timeout: 5000 },
  async () => {
    await fixture(async ({ create, terminal, store, database, events }) => {
      const prefix = 'a'.repeat(1048576 - 3);
      const savedPrefix = Promise.withResolvers<MessageRecord>();
      const continueStream = Promise.withResolvers<void>();
      const runs = create({
        store: {
          ...store,
          async saveOutput(input) {
            const result = await store.saveOutput(input);
            savedPrefix.resolve((await store.getMessage(result.messageId))!);
            return result;
          },
        },
      });
      const run = await runs.start({
        ...defaults,
        model: {
          async *stream() {
            yield { type: 'text-start', id: 'text' };
            yield { type: 'text-delta', id: 'text', delta: prefix };
            yield { type: 'text-delta', id: 'text', delta: '\ud83c' };
            await continueStream.promise;
            yield { type: 'text-delta', id: 'text', delta: '\udf31' };
            assert.fail('完整字符超限后不能继续模型流');
          },
        },
      });
      const partial = await savedPrefix.promise;
      assert.equal(partial.content, prefix);
      assert.equal(partial.parts[0].state, 'streaming');
      assert.equal(partial.content.isWellFormed(), true);
      continueStream.resolve();
      const ended = await terminal();
      assert.equal(ended.status, 'failed');
      assert.equal(ended.errorCode, 'model-output-too-large');
      const saved = database.store.getMessage(run.outputMessageId);
      assert.equal(saved.content, prefix);
      assert.equal(Buffer.byteLength(saved.content), 1048573);
      assert.equal(saved.parts[0].state, 'truncated');
      assert.equal(saved.content.includes('�'), false);
      assert.ok(
        events
          .filter((event) => event.type === 'part-delta' || event.type === 'output-delta')
          .every(({ delta }) => delta.isWellFormed()),
      );
    });
  },
);

test(
  '取消时孤立高代理项归一化超出剩余预算，保留截断失败且不被取消覆盖',
  { timeout: 5000 },
  async () => {
    await fixture(async ({ create, terminal, database }) => {
      const prefix = 'a'.repeat(1048576 - 2);
      const waiting = Promise.withResolvers<void>();
      const runs = create();
      const run = await runs.start({
        ...defaults,
        model: {
          async *stream({ signal }) {
            yield { type: 'text-start', id: 'text' };
            yield { type: 'text-delta', id: 'text', delta: prefix };
            yield { type: 'text-delta', id: 'text', delta: '\ud83c' };
            waiting.resolve();
            if (!signal.aborted) await once(signal, 'abort');
            yield { type: 'aborted', reason: 'cancelled' };
          },
        },
      });
      await waiting.promise;
      assert.equal(runs.cancel(run.runId), true);
      const ended = await terminal();
      assert.equal(ended.status, 'failed');
      assert.equal(ended.errorCode, 'model-output-too-large');
      const storedRun = database.store.getRun(run.runId);
      assert.equal(storedRun.status, 'failed');
      assert.equal(storedRun.errorCode, 'model-output-too-large');
      const saved = database.store.getMessage(run.outputMessageId);
      assert.equal(saved.status, 'interrupted');
      assert.equal(saved.content, prefix);
      assert.equal(saved.parts[0].state, 'truncated');
      assert.equal(Buffer.byteLength(saved.content), 1048574);
      assert.equal(saved.content.isWellFormed(), true);
      assert.equal(saved.content.includes('�'), false);
      assert.deepEqual(ended.parts, saved.parts);
    });
  },
);

test('孤立代理项在分块或运行结束时转为替换符，不能跨分块拼接字符', { timeout: 5000 }, async () => {
  for (const explicitEnd of [true, false])
    await fixture(async ({ create, terminal, database }) => {
      const runs = create();
      const run = await runs.start({
        ...defaults,
        model: {
          async *stream() {
            yield { type: 'reasoning-start', id: 'reason' };
            yield { type: 'reasoning-delta', id: 'reason', delta: '推理\ud83c' };
            if (explicitEnd) {
              yield { type: 'reasoning-end', id: 'reason' };
              yield { type: 'text-start', id: 'text' };
              yield { type: 'text-delta', id: 'text', delta: '\udf31正文' };
              yield { type: 'text-end', id: 'text' };
            }
            yield { type: 'finish' };
          },
        },
      });
      assert.equal((await terminal()).status, explicitEnd ? 'completed' : 'failed');
      if (!explicitEnd)
        assert.equal(database.store.getRun(run.runId).errorCode, 'model-empty-response');
      const saved = database.store.getMessage(run.outputMessageId);
      assert.deepEqual(
        saved.parts.map(({ kind, text }) => [kind, text]),
        [['reasoning', '推理�'], ...(explicitEnd ? [['text', '�正文']] : [])],
      );
      assert.equal(saved.content, explicitEnd ? '�正文' : '');
      assert.ok(saved.parts.every(({ state }) => state === 'complete'));
      assert.ok(saved.parts.every(({ text }) => text.isWellFormed()));
      assert.equal(JSON.stringify(saved).includes('🌱'), false);
    });
});

test('工具已执行后末步仅有思考仍判失败，保留前文且不重放工具', { timeout: 5000 }, async () => {
  await fixture(async ({ create, terminal, store, database }) => {
    let executions = 0;
    let requests = 0;
    const glob: ToolDefinition = {
      name: 'Glob',
      description: '测试用文件查找',
      inputSchema: z.object({ pattern: z.string() }),
      execute: async () => {
        executions++;
        return {
          type: 'glob' as const,
          rootPath: '/',
          files: [],
          visitedEntries: 0,
          matchedFiles: 0,
          scanComplete: true,
          truncated: false,
          truncationReason: null,
        };
      },
    };
    const runs = create({ tools: { definitions: [glob], store } });
    const run = await runs.start({
      ...defaults,
      workspaceRoot: process.cwd(),
      model: {
        toolsSupported: true,
        async *stream() {
          if (++requests === 1) {
            yield { type: 'text-delta', delta: '先查找文件。' };
            yield { type: 'tool-call', id: 'find', name: 'Glob', input: { pattern: '*.ts' } };
            yield { type: 'finish', toolCalls: true, finishReason: 'tool-calls' };
          } else {
            yield { type: 'reasoning-start', id: 'reason' };
            yield { type: 'reasoning-delta', id: 'reason', delta: '检查结果' };
            yield { type: 'reasoning-end', id: 'reason' };
            yield { type: 'finish', finishReason: 'stop' };
          }
        },
      },
    });
    assert.equal((await terminal()).errorCode, 'model-empty-response');
    assert.equal(requests, 2);
    assert.equal(executions, 1);
    const saved = database.store.getMessage(run.outputMessageId);
    assert.equal(saved.content, '先查找文件。');
    assert.equal(saved.status, 'interrupted');
    assert.equal(database.store.getRun(run.runId).status, 'failed');
    assert.ok(saved.parts.some((part) => part.kind === 'reasoning' && part.text === '检查结果'));
    await runs.dispose();
  });
});

test('慢存储保存冻结的分块快照，终态等待持久回执且保留最新推理', { timeout: 5000 }, async () => {
  await fixture(async ({ create, terminal, store, database, events }) => {
    const entered = Promise.withResolvers<void>();
    const continueStream = Promise.withResolvers<void>();
    const releaseStorage = Promise.withResolvers<void>();
    let inFlight = 0;
    let captured: SaveOutput | undefined;
    const runs = create({
      store: {
        ...store,
        async saveOutput(input) {
          assert.equal(++inFlight, 1);
          if (!captured) {
            captured = input;
            entered.resolve();
            await releaseStorage.promise;
          }
          const saved = await store.saveOutput(input);
          inFlight--;
          return saved;
        },
      },
    });
    const run = await runs.start({
      ...defaults,
      model: {
        async *stream() {
          yield { type: 'reasoning-start', id: 'reason' };
          yield { type: 'reasoning-delta', id: 'reason', delta: '第一段' };
          await continueStream.promise;
          yield { type: 'reasoning-delta', id: 'reason', delta: '第二段' };
          yield { type: 'reasoning-end', id: 'reason' };
          yield { type: 'text-start', id: 'answer' };
          yield { type: 'text-delta', id: 'answer', delta: '正文' };
          yield { type: 'text-end', id: 'answer' };
          yield { type: 'finish' };
        },
      },
    });
    await entered.promise;
    continueStream.resolve();
    while (!events.some((event) => event.type === 'part-ended' && event.part.kind === 'text'))
      await tick();
    // 冻结快照走分块投影路径，content 恒为空。
    const frozen = captured as Extract<SaveOutput, { parts: unknown }>;
    assert.equal(frozen.parts.length, 1);
    assert.equal(frozen.parts[0].text, '第一段');
    assert.equal(frozen.parts[0].state, 'streaming');
    assert.equal(frozen.content, undefined, '正文只能由单写入口从分块派生');
    assert.equal(database.store.getRun(run.runId).status, 'running');
    assert.equal(
      events.some((event) => event.type === 'run-finished'),
      false,
    );
    releaseStorage.resolve();
    const ended = await terminal();
    const saved = database.store.getMessage(run.outputMessageId);
    assert.equal(ended.status, 'completed');
    assert.deepEqual(
      saved.parts.map(({ text, state }) => [text, state]),
      [
        ['第一段第二段', 'complete'],
        ['正文', 'complete'],
      ],
    );
    assert.equal(saved.parts[0].partId, frozen.parts[0].partId);
    assert.equal(saved.content, '正文');
    assert.deepEqual(ended.parts, saved.parts);
  });
});

test(
  '三种协议可见推理独立持久化，私有元数据与推理不进入正文或下一轮历史',
  { timeout: 10000 },
  async () => {
    const record = getOfferingsOfProvider('minimax-cn').find(
      (entry) => entry.apiModelId === 'MiniMax-M3',
    );
    assert.ok(record);
    const visibleReasoning = '可见推理摘要🌱';
    for (const protocol of ['chat-completions', 'anthropic', 'responses'] as const) {
      await fixture(async ({ create, store, database, events }) => {
        const connection = {
          offeringId: record.id,
          protocol,
          apiKey: 'test-only',
          baseURL: 'http://127.0.0.1:8199/custom',
          settings: { maxOutputTokens: 128 },
        };
        const response = () =>
          new Response(
            protocolStream(protocol, {
              model: record.apiModelId,
              chunks: ['公开回答'],
              reasoning: visibleReasoning,
            }),
            { headers: { 'content-type': 'text/event-stream' } },
          );
        // 先确认真实适配器确实解码到了思考，防止上层过滤测试空过。
        const decoded = await Array.fromAsync(
          streamModelText({
            binding: createModelBinding(connection, { fetch: async () => response() }),
            messages: [{ role: 'user', content: '第一问' }],
          }),
        );
        assert.ok(
          decoded.some(
            (event) => event.type === 'reasoning-delta' && event.delta === visibleReasoning,
          ),
          protocol,
        );
        assert.equal(decoded.at(-1)!.type, 'finish');
        const bodies: Parameters<typeof textMessages>[0][] = [];
        const service = createChatService({
          conversations: store as ConversationStore,
          runs: create(),
          createModelDriver: (config, level) =>
            createModelDriver(config, level, {
              async fetch(_url, init) {
                bodies.push(JSON.parse(init!.body as string));
                return response();
              },
            }),
        });
        try {
          for (const [index, content] of ['第一问', '第二问'].entries()) {
            const started = await service.startRun(
              {
                sessionId: 'session',
                requestKey: `private-${index}`,
                content,
                reasoningLevel: 'on',
              },
              connection,
            );
            while (
              !events.some(
                (event) => event.type === 'run-finished' && event.runId === started.run.runId,
              )
            )
              await tick();
            assert.equal(database.store.getRun(started.run.runId).status, 'completed');
            const saved = database.store.getMessage(started.run.outputMessageId);
            assert.equal(saved.content, '公开回答');
            assert.deepEqual(
              saved.parts.map(({ kind, text, state, ordinal }) => ({ kind, text, state, ordinal })),
              [
                { kind: 'reasoning', text: visibleReasoning, state: 'complete', ordinal: 0 },
                { kind: 'text', text: '公开回答', state: 'complete', ordinal: 1 },
              ],
            );
            assert.equal(new Set(saved.parts.map(({ partId }) => partId)).size, 2);
            assert.ok(saved.parts.every(({ startedAt, endedAt }) => endedAt! >= startedAt));
          }
          assert.deepEqual(textMessages(bodies[1], protocol), [
            { role: 'user', content: '第一问' },
            { role: 'assistant', content: '公开回答' },
            { role: 'user', content: '第二问' },
          ]);
          const displayed = await service.listMessages({ sessionId: 'session' });
          for (const value of [events, displayed, bodies]) {
            const serialized = JSON.stringify(value);
            assert.ok(!serialized.includes('private-signature-test-only'));
            assert.ok(!serialized.includes('private-encrypted-test-only'));
          }
          assert.ok(JSON.stringify(events).includes(visibleReasoning));
          assert.ok(JSON.stringify(displayed).includes(visibleReasoning));
          assert.ok(!JSON.stringify(bodies).includes(visibleReasoning));
          assert.deepEqual(
            events.filter((event) => event.type === 'output-delta').map(({ delta }) => delta),
            ['公开回答', '公开回答'],
            '兼容正文增量不能混入推理',
          );
          assert.equal(bodies.length, 2);
        } finally {
          await service.dispose();
        }
      });
    }
  },
);

test('失败和取消的部分回答进入下一轮历史并明确标注未完成', { timeout: 5000 }, async () => {
  await fixture(async ({ create, store, events }) => {
    for (const status of ['failed', 'cancelled', 'completed'] as const) {
      await savedTurn(store, 'session', status, `${status}问题`, `${status}回答`, status);
    }
    await savedTurn(store, 'session', 'empty', '没有输出就停止', '', 'cancelled');
    const captured: (readonly ModelMessage[])[] = [];
    const service = createChatService({
      conversations: store as ConversationStore,
      runs: create(),
      createModelDriver: () => ({
        async *stream({ messages }) {
          captured.push(messages);
          yield { type: 'finish' };
        },
      }),
    });
    try {
      const before = await service.listMessages({ sessionId: 'session' });
      assert.ok(
        before.items.some(
          (message) => message.content === 'failed回答' && message.status !== 'complete',
        ),
      );
      assert.ok(
        before.items.some(
          (message) => message.content === 'cancelled回答' && message.status !== 'complete',
        ),
      );
      const started = await service.startRun(
        {
          sessionId: 'session',
          requestKey: 'next',
          content: '继续',
        },
        { offeringId: 'test/model', apiKey: 'fake' },
      );
      while (
        !events.some((event) => event.type === 'run-finished' && event.runId === started.run.runId)
      )
        await tick();
      assert.equal(captured.length, 1);
      const history = captured[0]!;
      assert.deepEqual(
        history.filter((m) => m.role === 'assistant'),
        [
          { role: 'assistant', content: 'failed回答' },
          { role: 'assistant', content: 'cancelled回答' },
          { role: 'assistant', content: 'completed回答' },
        ],
      );
      for (const answer of ['failed回答', 'cancelled回答']) {
        const index = history.findIndex((m) => m.content === answer);
        assert.match(String(history[index + 1]!.content), /assistant text is unfinished/);
      }
      assert.equal(
        history.filter((m) => String(m.content).includes('this run was interrupted')).length,
        3,
      );
      assert.equal(history.at(-1)!.content, '继续');
    } finally {
      await service.dispose();
    }
  });
});

for (const ending of ['cancelled', 'failed', 'process-interrupted'] as const) {
  for (const oldest of [false, true]) {
    test(
      `${ending} 后${oldest ? '超限压缩' : '普通历史'}保留已完成正文和工具结果`,
      { timeout: 10000 },
      async () => {
        await fixture(async ({ create, store, database, events }) => {
          const run = await store.beginRun({
            sessionId: 'session',
            runId: 'past',
            requestKey: 'past',
            inputMessageId: 'past-input',
            outputMessageId: 'past-output',
            content: '旧问题',
            modelRef: 'test/model',
          });

          let revision = 0;
          const parts: ChatMessage['parts'] = [
            {
              partId: 'confirmed',
              kind: 'text',
              ordinal: 0,
              text: '已经确认的正文',
              state: 'complete',
              startedAt: 1,
              endedAt: 2,
            },
          ];
          for (const status of ['succeeded', 'failed', 'unknown', 'cancelled'] as const) {
            const ordinal = parts.length;
            await store.beginModelStep({ runId: run.runId, stepId: status, ordinal: ordinal - 1 });
            parts.push({
              partId: status,
              kind: 'tool',
              ordinal,
              text: '{"pattern":"*"}',
              tool: {
                executionId: status,
                stepId: status,
                callId: `call-${status}`,
                name: 'Glob',
                status: 'input-streaming',
                inputText: '{"pattern":"*"}',
                startedAt: null,
                finishedAt: null,
              },
              state: 'complete',
              startedAt: 1,
              endedAt: 2,
            });
            await store.beginTool({
              name: 'Glob',
              executionId: status,
              runId: run.runId,
              stepId: status,
              callId: `call-${status}`,
              messageId: run.outputMessageId,
              partId: status,
              ordinal,
              revision: ++revision,
              parts,
            });
            await store.finishModelStep(status);
            await store.queueTool({ executionId: status, input: { pattern: '*' } });
            await store.claimTool(status);
            await store.finishTool({
              executionId: status,
              status,
              ...(status === 'succeeded'
                ? {
                    result: {
                      type: 'glob' as const,
                      rootPath: '/',
                      files: [],
                      visitedEntries: 0,
                      matchedFiles: 0,
                      scanComplete: true,
                      truncated: false,
                      truncationReason: null,
                    },
                  }
                : { errorCode: 'test-error', errorMessage: '已记录失败' }),
            });
          }
          const saved = await store.getMessage(run.outputMessageId);
          saved!.parts.push({
            partId: 'unfinished',
            kind: 'text',
            ordinal: 5,
            text: '未完成的尾部',
            state: ending === 'process-interrupted' ? 'streaming' : ending,
            startedAt: 3,
            endedAt: ending === 'process-interrupted' ? null : 4,
          });
          if (ending === 'process-interrupted') {
            await store.saveOutput({
              runId: run.runId,
              revision: revision + 1,
              parts: saved!.parts,
            });
            database.store.interruptRuns('process-interrupted');
          } else {
            await store.finishRun({
              runId: run.runId,
              revision: revision + 1,
              parts: saved!.parts,
              status: ending,
            });
          }
          await savedTurn(store, 'session', 'boundary', '后续问题', '后续回答');
          const requests: StreamInput[] = [];
          const conversations = {
            ...store,
            // 强制走实际超限回退，摘要选取仍由真实仓储执行。
            listMessages: async (input: Parameters<TestStore['listMessages']>[0]) => {
              const page = await store.listMessages(input);
              return oldest
                ? {
                    ...page,
                    items: page.items.map((m) =>
                      m.runId === run.runId ? { ...m, contentLength: 9 * 1024 * 1024 } : m,
                    ),
                  }
                : page;
            },
          } as ConversationStore;
          const service = createChatService({
            conversations,
            runs: create({
              readModelPreferences: async () => ({
                timeoutMs: 60_000,
                retryCount: 0,
                contextCompactionKeepTurns: 1,
              }),
            }),
            // 不提供 runtimeHistory：普通工具历史不应依赖子代理事件。
            createModelDriver: () => ({
              contextWindow: 32000,
              async *stream(input) {
                requests.push(input);
                yield { type: 'text-delta', delta: '摘要或回答' };
                yield { type: 'finish', finishReason: 'stop' };
              },
            }),
          });
          try {
            const next = await service.startRun(
              { sessionId: 'session', requestKey: 'next', content: '继续' },
              { offeringId: 'test/model', apiKey: 'fake' },
            );
            while (!events.some((e) => e.type === 'run-finished' && e.runId === next.run.runId))
              await tick();
            assert.equal(
              (await store.getRun(next.run.runId))!.status,
              'completed',
              JSON.stringify(await store.getRun(next.run.runId)),
            );
            const history = requests[0]!.messages;
            const serialized = JSON.stringify(history);
            assert.match(serialized, /已经确认的正文/);
            assert.match(serialized, /已记录失败/);
            assert.match(serialized, /this run was interrupted/);
            assert.match(serialized, /未完成的尾部/);
            assert.match(serialized, /assistant text is unfinished/);
            assert.match(serialized, /call-unknown/);
            assert.match(serialized, /call-cancelled/);
            assert.match(serialized, /Check current state before retrying/);
            assert.equal(serialized.split('call-unknown').length - 1, 1);
            assert.equal(serialized.split('call-cancelled').length - 1, 1);
            assert.equal(serialized.split('call-succeeded').length - 1, 2);
            assert.equal(serialized.split('call-failed').length - 1, 2);
            if (!oldest) {
              const calls = history.flatMap((m) =>
                Array.isArray(m.content) ? m.content.filter((p) => p.type === 'tool-call') : [],
              );
              const results = history.flatMap((m) =>
                Array.isArray(m.content) ? m.content.filter((p) => p.type === 'tool-result') : [],
              );
              assert.deepEqual(
                calls.map((p) => p.toolCallId),
                ['call-succeeded', 'call-failed'],
              );
              assert.deepEqual(
                results.map((p) => p.toolCallId),
                ['call-succeeded', 'call-failed'],
              );
            }
            assert.equal(!!requests[0]!.contextSummary, oldest);
          } finally {
            await service.dispose();
          }
        });
      },
    );
  }
}

test('历史读取不再按 64 条或 256000 字节静默丢弃旧消息', { timeout: 5000 }, async () => {
  await fixture(async ({ create, store, events }) => {
    await store.createSession({ sessionId: 'count', title: '数量上限' });
    for (let index = 0; index < 40; index++) {
      await savedTurn(store, 'count', index, `问${index}`, `答${index}`);
    }
    const expected = Array.from({ length: 40 }, (_, index) => [
      { role: 'user', content: `问${index}` },
      { role: 'assistant', content: `答${index}` },
    ]).flat();
    const contexts: (readonly ModelMessage[])[] = [];
    const service = createChatService({
      conversations: store as ConversationStore,
      runs: create(),
      createModelDriver: () => ({
        async *stream({ messages }) {
          contexts.push(messages);
          yield { type: 'finish' };
        },
      }),
    });
    const run = async (sessionId: string) => {
      const started = await service.startRun(
        {
          sessionId,
          requestKey: 'bounded',
          content: '当前输入',
        },
        { offeringId: 'test/model', apiKey: 'fake' },
      );
      while (
        !events.some((event) => event.type === 'run-finished' && event.runId === started.run.runId)
      )
        await tick();
      return contexts.at(-1)!;
    };
    try {
      assert.deepEqual(await run('count'), [...expected, { role: 'user', content: '当前输入' }]);
      for (const extra of [0, 1]) {
        const sessionId = `bytes-${extra}`;
        await store.createSession({ sessionId, title: '字节边界' });
        await savedTurn(store, sessionId, 0, '较早问题', '较早回答');
        const input = 'a'.repeat(100000);
        const answer = '中'.repeat(52000 + extra);
        await savedTurn(store, sessionId, 1, input, answer);
        const history = (await run(sessionId)).slice(0, -1);
        assert.deepEqual(history, [
          { role: 'user', content: '较早问题' },
          { role: 'assistant', content: '较早回答' },
          { role: 'user', content: input },
          { role: 'assistant', content: answer },
        ]);
        const saved = (await store.getMessage(`${sessionId}-1-output`))!;
        assert.equal(saved.content, answer, '裁剪模型历史不能改写已保存的消息');
      }
    } finally {
      await service.dispose();
    }
  });
});

test('自动压缩保存摘要和边界，重开数据库后保留近期历史与原始记录', { timeout: 10000 }, async () => {
  await fixture(async ({ create, store, databasePath, events }) => {
    await store.createSession({ sessionId: 'compact-test', title: '压缩测试' });
    for (let index = 0; index < 3; index++) {
      await savedTurn(
        store,
        'compact-test',
        index,
        `旧问题${index}`.repeat(20),
        `旧回答${index}`.repeat(20),
      );
    }
    const requests: StreamInput[] = [];
    const model: ModelDriver = {
      contextWindow: 2048,
      async *stream(input) {
        requests.push(input);
        yield { type: 'text-delta', delta: input.contextSummary ? '压缩后的历史摘要' : '正常回答' };
        yield { type: 'finish', finishReason: 'stop' };
      },
    };
    const runs = create({
      readModelPreferences: async () => ({
        timeoutMs: 300000,
        retryCount: 0,
        contextCompactThresholdPercent: 10,
        contextCompactionKeepTurns: 1,
      }),
    });
    const service = createChatService({
      conversations: store as ConversationStore,
      runs,
      createModelDriver: () => model,
    });
    try {
      const started = await service.startRun(
        { sessionId: 'compact-test', requestKey: 'compact-now', content: '新的问题' },
        { offeringId: 'test/model', apiKey: 'fake' },
      );
      while (
        !events.some((event) => event.type === 'run-finished' && event.runId === started.run.runId)
      )
        await tick();
      assert.equal((await store.getRun(started.run.runId)).status, 'completed');
      assert.ok(requests.length >= 2);
      assert.equal(requests[0]!.contextSummary, true);
      assert.equal(requests[0]!.tools, undefined);
      const summaryRequests = requests.filter((request) => request.contextSummary);
      assert.match(JSON.stringify(summaryRequests), /旧问题0/);
      assert.doesNotMatch(JSON.stringify(summaryRequests), /旧问题2/);
      assert.match(JSON.stringify(requests.at(-1)!.messages), /压缩后的历史摘要/);
      assert.match(JSON.stringify(requests.at(-1)!.messages), /旧问题2/);
      assert.doesNotMatch(JSON.stringify(requests.at(-1)!.messages), /旧问题0/);
      const reopened = await openDatabase({ databasePath, migrationsDirectory: resources });
      try {
        assert.equal(
          reopened.store.getContextCompaction('compact-test')?.summary,
          '压缩后的历史摘要',
        );
        assert.equal(
          reopened.store.getMessage('compact-test-0-input')?.content,
          '旧问题0'.repeat(20),
        );
      } finally {
        reopened.close();
      }
      model.contextWindow = 1_000_000;
      const resumed = await service.startRun(
        { sessionId: 'compact-test', requestKey: 'resume', content: '继续提问' },
        { offeringId: 'test/model', apiKey: 'fake' },
      );
      while (
        !events.some((event) => event.type === 'run-finished' && event.runId === resumed.run.runId)
      )
        await tick();
      assert.equal((await store.getRun(resumed.run.runId)).status, 'completed');
      assert.match(JSON.stringify(requests.at(-1)!.messages), /压缩后的历史摘要/);
      assert.match(JSON.stringify(requests.at(-1)!.messages), /旧问题2/);
      assert.doesNotMatch(JSON.stringify(requests.at(-1)!.messages), /旧问题0/);
    } finally {
      await service.dispose();
    }
  });
});

test('摘要请求失败不保存压缩边界或发送正常模型请求', { timeout: 10000 }, async () => {
  await fixture(async ({ create, store, events, database }) => {
    await store.createSession({ sessionId: 'compact-fail', title: '压缩失败' });
    for (let index = 0; index < 3; index++)
      await savedTurn(
        store,
        'compact-fail',
        index,
        `问题${index}`.repeat(30),
        `回答${index}`.repeat(30),
      );
    let calls = 0;
    const runs = create({
      readModelPreferences: async () => ({
        timeoutMs: 300000,
        retryCount: 0,
        contextCompactThresholdPercent: 10,
        contextCompactionKeepTurns: 1,
      }),
    });
    const service = createChatService({
      conversations: store as ConversationStore,
      runs,
      createModelDriver: () => ({
        contextWindow: 2048,
        async *stream() {
          calls++;
          yield { type: 'error', code: 'api-error' };
        },
      }),
    });
    try {
      const started = await service.startRun(
        { sessionId: 'compact-fail', requestKey: 'fail', content: '新问题' },
        { offeringId: 'test/model', apiKey: 'fake' },
      );
      while (
        !events.some((event) => event.type === 'run-finished' && event.runId === started.run.runId)
      )
        await tick();
      const run = await store.getRun(started.run.runId);
      assert.equal(run.status, 'failed');
      assert.equal(run.errorCode, 'context-compaction-failed');
      assert.equal(calls, 1);
      assert.equal(await store.getContextCompaction('compact-fail'), null);
      assert.equal(database.store.queryUsageBuckets(0)[0]?.failedRequests, 1);
      assert.equal((await store.getMessage('compact-fail-0-input')).content, '问题0'.repeat(30));
    } finally {
      await service.dispose();
    }
  });
});

test('取消正在生成的摘要不写入压缩边界', { timeout: 10000 }, async () => {
  await fixture(async ({ create, store, events, database }) => {
    await store.createSession({ sessionId: 'compact-cancel', title: '取消压缩' });
    for (let index = 0; index < 3; index++)
      await savedTurn(
        store,
        'compact-cancel',
        index,
        `问题${index}`.repeat(30),
        `回答${index}`.repeat(30),
      );
    const entered = Promise.withResolvers<void>();
    const runs = create({
      readModelPreferences: async () => ({
        timeoutMs: 300000,
        retryCount: 0,
        contextCompactThresholdPercent: 10,
        contextCompactionKeepTurns: 1,
      }),
    });
    const service = createChatService({
      conversations: store as ConversationStore,
      runs,
      createModelDriver: () => ({
        contextWindow: 2048,
        async *stream(input) {
          entered.resolve();
          if (!input.signal.aborted) await once(input.signal, 'abort');
          yield { type: 'aborted', reason: 'cancelled' };
        },
      }),
    });
    try {
      const started = await service.startRun(
        { sessionId: 'compact-cancel', requestKey: 'cancel', content: '新问题' },
        { offeringId: 'test/model', apiKey: 'fake' },
      );
      await entered.promise;
      assert.equal(runs.cancel(started.run.runId), true);
      while (
        !events.some((event) => event.type === 'run-finished' && event.runId === started.run.runId)
      )
        await tick();
      assert.equal((await store.getRun(started.run.runId)).status, 'cancelled');
      assert.equal(await store.getContextCompaction('compact-cancel'), null);
      assert.equal(database.store.queryUsageBuckets(0)[0]?.totalRequests, 1);
      assert.equal(database.store.queryUsageBuckets(0)[0]?.failedRequests, 0);
    } finally {
      await service.dispose();
    }
  });
});

for (const reason of ['process-interrupted', 'app-shutdown'] as const) {
  test(`${reason} 将未完成摘要请求记为中断，不重放模型`, { timeout: 5000 }, async () => {
    await fixture(async ({ store, database }) => {
      await store.beginRun({
        sessionId: 'session',
        runId: 'interrupted-compact',
        requestKey: 'interrupted-compact',
        inputMessageId: 'interrupted-compact-input',
        outputMessageId: 'interrupted-compact-output',
        content: '输入',
        modelRef: 'test/model',
      });
      await store.beginContextCompactionAttempt({
        attemptId: 'interrupted-attempt',
        sessionId: 'session',
        runId: 'interrupted-compact',
        modelId: 'test/model',
      });
      database.store.interruptRuns(reason);
      assert.equal((await store.getRun('interrupted-compact')).status, 'interrupted');
      assert.equal(database.store.queryUsageBuckets(0)[0]?.totalRequests, 1);
      assert.equal(database.store.queryUsageBuckets(0)[0]?.failedRequests, 0);
      await assert.rejects(
        store.failContextCompactionAttempt({
          attemptId: 'interrupted-attempt',
          runId: 'interrupted-compact',
          status: 'failed',
        }),
      );
      assert.equal(await store.getContextCompaction('session'), null);
    });
  });
}

test('未知模型窗口的超长会话先压缩最老历史再继续', { timeout: 60000 }, async () => {
  await fixture(async ({ create, store, events, database }) => {
    const sessionId = 'compact-overflow';
    await store.createSession({ sessionId, title: '超长会话' });
    for (let index = 0; index < 1025; index++)
      await savedTurn(store, sessionId, index, `问题${index}`, `回答${index}`);
    const requests: StreamInput[] = [];
    const service = createChatService({
      conversations: store as ConversationStore,
      runs: create(),
      createModelDriver: () => ({
        async *stream(input) {
          requests.push(input);
          yield { type: 'text-delta', delta: input.contextSummary ? '最早历史摘要' : '继续回答' };
          yield { type: 'finish', finishReason: 'stop' };
        },
      }),
    });
    try {
      const started = await service.startRun(
        { sessionId, requestKey: 'overflow', content: '继续' },
        { offeringId: 'test/model', apiKey: 'fake' },
      );
      while (
        !events.some((event) => event.type === 'run-finished' && event.runId === started.run.runId)
      )
        await tick();
      assert.equal((await store.getRun(started.run.runId)).status, 'completed');
      assert.ok(requests.some((request) => request.contextSummary));
      const final = requests.at(-1)!;
      assert.match(JSON.stringify(final.messages), /最早历史摘要/);
      assert.match(JSON.stringify(final.messages), /问题1024/);
      assert.doesNotMatch(JSON.stringify(final.messages), /问题0/);
      assert.equal((await store.getMessage(`${sessionId}-0-input`)).content, '问题0');
      assert.ok(database.store.getContextCompaction(sessionId));
      assert.equal(
        database.store.queryUsageBuckets(0).reduce((sum, bucket) => sum + bucket.totalRequests, 0),
        requests.filter((request) => request.contextSummary).length,
      );
    } finally {
      await service.dispose();
    }
  });
});

test('分段摘要后续请求失败时保留原边界并记录已完成请求', { timeout: 10000 }, async () => {
  await fixture(async ({ create, store, events, database }) => {
    const sessionId = 'compact-segment-fail';
    await store.createSession({ sessionId, title: '分段失败' });
    for (let index = 0; index < 3; index++)
      await savedTurn(
        store,
        sessionId,
        index,
        `问题${index}`.repeat(100),
        `回答${index}`.repeat(100),
      );
    let calls = 0;
    const service = createChatService({
      conversations: store as ConversationStore,
      runs: create({
        readModelPreferences: async () => ({
          timeoutMs: 300000,
          retryCount: 0,
          contextCompactThresholdPercent: 10,
          contextCompactionKeepTurns: 1,
        }),
      }),
      createModelDriver: () => ({
        contextWindow: 4096,
        async *stream() {
          calls++;
          if (calls === 1) {
            yield { type: 'text-delta', delta: '部分摘要' };
            yield { type: 'finish', finishReason: 'stop' };
          } else yield { type: 'error', code: 'api-error' };
        },
      }),
    });
    try {
      const started = await service.startRun(
        { sessionId, requestKey: 'fail-second', content: '继续' },
        { offeringId: 'test/model', apiKey: 'fake' },
      );
      while (
        !events.some((event) => event.type === 'run-finished' && event.runId === started.run.runId)
      )
        await tick();
      assert.equal((await store.getRun(started.run.runId)).errorCode, 'context-compaction-failed');
      assert.equal(await store.getContextCompaction(sessionId), null);
      const buckets = database.store.queryUsageBuckets(0);
      assert.equal(
        buckets.reduce((sum, bucket) => sum + bucket.succeededRequests, 0),
        1,
      );
      assert.equal(
        buckets.reduce((sum, bucket) => sum + bucket.failedRequests, 0),
        1,
      );
      assert.equal((await store.getMessage(`${sessionId}-0-input`)).content, '问题0'.repeat(100));
    } finally {
      await service.dispose();
    }
  });
});

test('摘要输出截断失败仍记录模型报告的用量', { timeout: 10000 }, async () => {
  await fixture(async ({ create, store, events, database }) => {
    const sessionId = 'compact-truncated-usage';
    await store.createSession({ sessionId, title: '截断用量' });
    for (let index = 0; index < 3; index++)
      await savedTurn(
        store,
        sessionId,
        index,
        `问题${index}`.repeat(50),
        `回答${index}`.repeat(50),
      );
    const service = createChatService({
      conversations: store as ConversationStore,
      runs: create({
        readModelPreferences: async () => ({
          timeoutMs: 300000,
          retryCount: 0,
          contextCompactThresholdPercent: 10,
          contextCompactionKeepTurns: 1,
        }),
      }),
      createModelDriver: () => ({
        contextWindow: 4096,
        async *stream() {
          yield { type: 'text-delta', delta: '不完整摘要' };
          yield {
            type: 'finish',
            finishReason: 'length',
            usage: {
              inputTokens: 700,
              outputTokens: 100,
              totalTokens: 800,
              reasoningTokens: null,
              cacheReadTokens: null,
              cacheWriteTokens: null,
            },
          };
        },
      }),
    });
    try {
      const started = await service.startRun(
        { sessionId, requestKey: 'truncated', content: '继续' },
        { offeringId: 'test/model', apiKey: 'fake' },
      );
      while (
        !events.some((event) => event.type === 'run-finished' && event.runId === started.run.runId)
      )
        await tick();
      assert.equal((await store.getRun(started.run.runId)).errorCode, 'context-compaction-failed');
      assert.equal(await store.getContextCompaction(sessionId), null);
      const [bucket] = database.store.queryUsageBuckets(0);
      assert.equal(bucket?.failedRequests, 1);
      assert.equal(bucket?.inputTokens, 700);
      assert.equal(bucket?.outputTokens, 100);
      assert.equal(bucket?.totalTokens, 800);
    } finally {
      await service.dispose();
    }
  });
});

for (const scenario of ['保存冲突', '保存前取消'] as const) {
  test(`摘要完成后${scenario}仍记录已报告用量`, { timeout: 10000 }, async () => {
    await fixture(async ({ create, store, events, database }) => {
      const sessionId = `compact-usage-${scenario}`;
      await store.createSession({ sessionId, title: scenario });
      for (let index = 0; index < 3; index++)
        await savedTurn(
          store,
          sessionId,
          index,
          `问题${index}`.repeat(40),
          `回答${index}`.repeat(40),
        );
      const runs = create({
        readModelPreferences: async () => ({
          timeoutMs: 300000,
          retryCount: 0,
          contextCompactThresholdPercent: 10,
          contextCompactionKeepTurns: 1,
        }),
      });
      const conversations = {
        ...store,
        async saveContextCompaction(input: { runId: string }) {
          if (scenario === '保存前取消') assert.equal(runs.cancel(input.runId), true);
          throw new Error('模拟摘要边界保存失败');
        },
      };
      const service = createChatService({
        conversations: conversations as unknown as ConversationStore,
        runs,
        createModelDriver: () => ({
          contextWindow: 4096,
          async *stream() {
            yield { type: 'text-delta', delta: '摘要' };
            yield {
              type: 'finish',
              finishReason: 'stop',
              usage: {
                inputTokens: 700,
                outputTokens: 100,
                totalTokens: 800,
                reasoningTokens: null,
                cacheReadTokens: null,
                cacheWriteTokens: null,
              },
            };
          },
        }),
      });
      try {
        const started = await service.startRun(
          { sessionId, requestKey: scenario, content: '继续' },
          { offeringId: 'test/model', apiKey: 'fake' },
        );
        while (
          !events.some(
            (event) => event.type === 'run-finished' && event.runId === started.run.runId,
          )
        )
          await tick();
        assert.equal(
          (await store.getRun(started.run.runId)).status,
          scenario === '保存前取消' ? 'cancelled' : 'failed',
        );
        assert.equal(await store.getContextCompaction(sessionId), null);
        const [bucket] = database.store.queryUsageBuckets(0);
        assert.equal(bucket?.totalRequests, 1);
        assert.equal(bucket?.failedRequests, scenario === '保存冲突' ? 1 : 0);
        assert.equal(bucket?.inputTokens, 700);
        assert.equal(bucket?.outputTokens, 100);
        assert.equal(bucket?.totalTokens, 800);
      } finally {
        await service.dispose();
      }
    });
  });
}

test('历史必然超过摘要请求上限时提示并保留原始对话', { timeout: 10000 }, async () => {
  await fixture(async ({ create, store, events, database }) => {
    const sessionId = 'compact-request-limit';
    await store.createSession({ sessionId, title: '摘要次数上限' });
    await savedTurn(store, sessionId, 0, 'a'.repeat(100000), '旧回答');
    await savedTurn(store, sessionId, 1, '近期问题', '近期回答');
    let calls = 0;
    const service = createChatService({
      conversations: store as ConversationStore,
      runs: create({
        readModelPreferences: async () => ({
          timeoutMs: 60_000,
          retryCount: 0,
          contextCompactionKeepTurns: 1,
        }),
      }),
      createModelDriver: () => ({
        contextWindow: 2048,
        async *stream() {
          calls++;
          yield { type: 'text-delta', delta: '不应调用' };
          yield { type: 'finish', finishReason: 'stop' };
        },
      }),
    });
    try {
      const started = await service.startRun(
        { sessionId, requestKey: 'limit', content: '继续' },
        { offeringId: 'test/model', apiKey: 'fake' },
      );
      while (
        !events.some((event) => event.type === 'run-finished' && event.runId === started.run.runId)
      )
        await tick();
      assert.equal((await store.getRun(started.run.runId)).errorCode, 'context-compaction-limit');
      assert.equal(calls, 0);
      assert.equal(await store.getContextCompaction(sessionId), null);
      assert.equal((await store.getMessage(`${sessionId}-0-input`)).content.length, 100000);
      assert.equal(database.store.queryUsageBuckets(0).length, 0);
    } finally {
      await service.dispose();
    }
  });
});

for (const priorBoundary of [false, true]) {
  test(
    `中断尾部超过模型窗口时不被旧用量低估，早期完整边界=${priorBoundary}`,
    { timeout: 5000 },
    async () => {
      await fixture(async ({ create, store, events }) => {
        if (priorBoundary)
          await savedTurn(store, 'session', 'earlier', '早期问题', '早期已完成答复');
        await savedTurn(
          store,
          'session',
          'interrupted',
          '继续处理',
          '中'.repeat(6000),
          'cancelled',
        );
        const conversations = {
          ...store,
          async listModelAttempts() {
            return [
              {
                status: 'succeeded',
                modelId: 'test/model',
                finishedAt: 1,
                usage: { inputTokens: 10, outputTokens: 10 },
              },
            ];
          },
        } as unknown as ConversationStore;
        let summaries = 0;
        let ordinaryRequests = 0;
        const chat = createChatService({
          conversations,
          runs: create({
            readModelPreferences: async () => ({
              timeoutMs: 60_000,
              retryCount: 0,
              contextCompactionKeepTurns: 1,
            }),
          }),
          createModelDriver: () => ({
            contextWindow: 2048,
            async *stream(input) {
              if (input.contextSummary) summaries++;
              else ordinaryRequests++;
              yield { type: 'text-delta', delta: '早期历史摘要' };
              yield { type: 'finish', finishReason: 'stop' };
            },
          }),
        });
        try {
          const next = await chat.startRun(
            { sessionId: 'session', requestKey: 'next', content: '继续' },
            { offeringId: 'test/model', apiKey: 'fake' },
          );
          while (!events.some((e) => e.type === 'run-finished' && e.runId === next.run.runId))
            await tick();
          assert.equal(ordinaryRequests, 0, '不能把超窗历史直接发给普通模型请求');
          assert.equal(summaries, priorBoundary ? 1 : 0);
          assert.equal(
            (await store.getRun(next.run.runId)).errorCode,
            'context-no-compressible-history',
          );
          assert.equal(
            (await store.getMessage('session-interrupted-output')).content,
            '中'.repeat(6000),
          );
        } finally {
          await chat.dispose();
        }
      });
    },
  );
}

test('工具结果膨胀超出读取预算时分批压缩最早的完整历史', { timeout: 60000 }, async () => {
  await fixture(async ({ create, store, events }) => {
    const sessionId = 'compact-expanded-tools';
    await store.createSession({ sessionId, title: '工具结果膨胀' });
    for (let index = 0; index < 10; index++)
      await savedTurn(store, sessionId, index, `问题${index}`, `回答${index}`);
    const toolText = 'x'.repeat(1024 * 1024);
    const conversations = {
      ...store,
      async getMessage(messageId: string) {
        const message = await store.getMessage(messageId);
        if (message.role !== 'assistant' || !message.runId.startsWith(`${sessionId}-`))
          return message;
        return {
          ...message,
          parts: [{ kind: 'tool', text: '{}', tool: { executionId: message.runId } }],
        };
      },
      async getToolExecution(executionId: string) {
        return {
          status: 'succeeded',
          callId: executionId,
          name: 'Read',
          input: {},
          result: { type: 'command', stdout: toolText },
        };
      },
      async listModelAttempts() {
        return [
          {
            status: 'succeeded',
            modelId: 'test/model',
            finishedAt: 1,
            usage: { inputTokens: 99_000_000, outputTokens: 0 },
          },
        ];
      },
    };
    let summaries = 0;
    const service = createChatService({
      conversations: conversations as unknown as ConversationStore,
      runs: create(),
      createModelDriver: () => ({
        contextWindow: 100_000_000,
        async *stream(input) {
          if (input.contextSummary) summaries++;
          yield { type: 'text-delta', delta: input.contextSummary ? '旧工具结果摘要' : '继续回答' };
          yield { type: 'finish', finishReason: 'stop' };
        },
      }),
    });
    try {
      const started = await service.startRun(
        { sessionId, requestKey: 'expanded', content: '继续' },
        { offeringId: 'test/model', apiKey: 'fake' },
      );
      while (
        !events.some((event) => event.type === 'run-finished' && event.runId === started.run.runId)
      )
        await tick();
      assert.equal((await store.getRun(started.run.runId)).status, 'completed');
      assert.equal(
        (await store.getContextCompaction(sessionId))?.throughSequence,
        14,
        '超限批次仍保留最近三轮',
      );
      assert.equal(summaries, 1, '压缩后不能继续使用压缩前的模型用量');
      assert.equal((await store.getMessage(`${sessionId}-0-input`)).content, '问题0');
    } finally {
      await service.dispose();
    }
  });
});

test('超长历史裁去较新组后没有助手边界时拒绝发送部分历史', { timeout: 30000 }, async () => {
  await fixture(async ({ create, store, events }) => {
    const sessionId = 'compact-no-old-boundary';
    await store.createSession({ sessionId, title: '没有完整边界' });
    await savedTurn(store, sessionId, 0, 'u'.repeat(700000), '旧回答');
    await savedTurn(store, sessionId, 1, '较新的问题', '较新的回答');
    const conversations = {
      ...store,
      async getMessage(messageId: string) {
        const message = await store.getMessage(messageId);
        if (messageId !== `${sessionId}-0-output`) return message;
        return {
          ...message,
          parts: [{ kind: 'tool', text: '{}', tool: { executionId: 'oversized-result' } }],
        };
      },
      async getToolExecution() {
        return {
          status: 'succeeded',
          callId: 'oversized-result',
          name: 'Read',
          input: {},
          result: { type: 'knowledge', content: 'x'.repeat(8 * 1024 * 1024 - 300000) },
        };
      },
    };
    let calls = 0;
    const service = createChatService({
      conversations: conversations as unknown as ConversationStore,
      runs: create({
        readModelPreferences: async () => ({
          timeoutMs: 60_000,
          retryCount: 0,
          contextCompactionKeepTurns: 1,
        }),
      }),
      createModelDriver: () => ({
        async *stream() {
          calls++;
          yield { type: 'finish', finishReason: 'stop' };
        },
      }),
    });
    try {
      const started = await service.startRun(
        { sessionId, requestKey: 'no-boundary', content: '继续' },
        { offeringId: 'test/model', apiKey: 'fake' },
      );
      while (
        !events.some((event) => event.type === 'run-finished' && event.runId === started.run.runId)
      )
        await tick();
      assert.equal((await store.getRun(started.run.runId)).errorCode, 'context-history-too-large');
      assert.equal(calls, 0);
      assert.equal((await store.getMessage(`${sessionId}-1-input`)).content, '较新的问题');
    } finally {
      await service.dispose();
    }
  });
});

test('上下文接近窗口上限且无完整压缩边界时提示用户', { timeout: 10000 }, async () => {
  await fixture(async ({ create, store, events }) => {
    let calls = 0;
    const service = createChatService({
      conversations: store as ConversationStore,
      runs: create(),
      createModelDriver: () => ({
        contextWindow: 2048,
        async *stream() {
          calls++;
          yield { type: 'finish', finishReason: 'stop' };
        },
      }),
    });
    try {
      const started = await service.startRun(
        { sessionId: null, requestKey: 'too-large-first-input', content: '中'.repeat(4000) },
        { offeringId: 'test/model', apiKey: 'fake' },
      );
      while (
        !events.some((event) => event.type === 'run-finished' && event.runId === started.run.runId)
      )
        await tick();
      assert.equal(
        (await store.getRun(started.run.runId)).errorCode,
        'context-no-compressible-history',
      );
      assert.equal(calls, 0);
    } finally {
      await service.dispose();
    }
  });
});

test('自动输出额度很大但输入仍有余量时，不误报无压缩边界', { timeout: 10000 }, async () => {
  await fixture(async ({ create, store, terminal }) => {
    let calls = 0;
    const service = createChatService({
      conversations: store as ConversationStore,
      runs: create({
        readModelPreferences: async () => ({
          timeoutMs: 300000,
          retryCount: 0,
          contextCompactThresholdPercent: 10,
        }),
      }),
      createModelDriver: () => ({
        contextWindow: 2048,
        maxOutputTokens: 2048,
        contextOutputReserve: 204,
        async *stream(input) {
          assert.equal(input.contextSummary, undefined);
          calls++;
          yield { type: 'text-delta', delta: '可以正常回答' };
          yield { type: 'finish', finishReason: 'stop' };
        },
      }),
    });
    try {
      await service.startRun(
        { sessionId: null, requestKey: 'large-output-capacity', content: '中'.repeat(1000) },
        { offeringId: 'test/model', apiKey: 'fake' },
      );
      assert.equal((await terminal()).status, 'completed');
      assert.equal(calls, 1);
    } finally {
      await service.dispose();
    }
  });
});

test('模型最大输出占满窗口时提示调整，不反复请求摘要', { timeout: 10000 }, async () => {
  await fixture(async ({ create, store, events }) => {
    let calls = 0;
    const service = createChatService({
      conversations: store as ConversationStore,
      runs: create(),
      createModelDriver: () => ({
        contextWindow: 2048,
        maxOutputTokens: 2048,
        async *stream() {
          calls++;
          yield { type: 'finish', finishReason: 'stop' };
        },
      }),
    });
    try {
      const started = await service.startRun(
        { sessionId: null, requestKey: 'output-too-large', content: '你好' },
        { offeringId: 'test/model', apiKey: 'fake' },
      );
      while (
        !events.some((event) => event.type === 'run-finished' && event.runId === started.run.runId)
      )
        await tick();
      assert.equal(
        (await store.getRun(started.run.runId)).errorCode,
        'context-output-limit-too-large',
      );
      assert.equal(calls, 0);
    } finally {
      await service.dispose();
    }
  });
});

test('历史超过读取上限时明确失败，不调用模型或截断历史', { timeout: 5000 }, async () => {
  await fixture(async ({ store, create, events }) => {
    const conversations = {
      ...store,
      async listMessages() {
        return {
          items: [
            {
              messageId: 'old',
              sessionId: 'session',
              runId: 'old-run',
              sequence: 1,
              role: 'user' as const,
              status: 'complete' as const,
              revision: 1,
              preview: '',
              contentLength: 9 * 1024 * 1024,
              createdAt: 1,
              updatedAt: 1,
            },
          ],
          nextCursor: null,
        };
      },
    };
    let calls = 0;
    const runs = create();
    const service = createChatService({
      conversations: conversations as unknown as ConversationStore,
      runs,
      createModelDriver: () => ({
        async *stream() {
          calls++;
          yield { type: 'finish' };
        },
      }),
    });
    try {
      const started = await service.startRun(
        { sessionId: 'session', requestKey: 'too-large', content: '输入' },
        { offeringId: 'test/model', apiKey: 'fake' },
      );
      while (
        !events.some((event) => event.type === 'run-finished' && event.runId === started.run.runId)
      )
        await tick();
      assert.equal((await store.getRun(started.run.runId)).errorCode, 'context-history-too-large');
      assert.equal(calls, 0);
    } finally {
      await service.dispose();
    }
  });
});

test(
  '真实进程中断后重启保留已提交片段，标为中断且同请求不自动重放',
  { timeout: 15000 },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'limea-harness-'));
    const databasePath = join(directory, 'limea.sqlite');
    let child: ChildProcess | undefined;
    let database: OpenedDatabase | undefined;
    let runs: RunController | undefined;
    try {
      child = spawn(
        process.execPath,
        ['tests/fixtures/harness-interrupt.ts', databasePath, resources],
        { stdio: ['ignore', 'ignore', 'pipe', 'ipc'], windowsHide: true },
      );
      let stderr = '';
      child.stderr!.on('data', (data) => {
        stderr += data;
      });
      const exited = once(child, 'exit');
      const [saved] = await Promise.race([
        once(child, 'message'),
        exited.then(() => {
          throw new Error(stderr || '进程提前退出');
        }),
      ]);
      child.kill('SIGKILL');
      await exited;
      database = await openDatabase({ databasePath, migrationsDirectory: resources });
      const reopened = database as FixtureDatabase;
      assert.equal(reopened.store.getRun(saved.runId).status, 'interrupted');
      assert.equal(reopened.store.getRun(saved.runId).errorCode, 'process-interrupted');
      assert.equal(reopened.store.getMessage(saved.messageId).content, '崩溃前片段');
      let calls = 0;
      runs = createRunController({
        store: {
          beginRun: async (input) => reopened.store.beginRun(input),
          saveOutput: async (input) => reopened.store.saveOutput(input),
          finishRun: async (input) => reopened.store.finishRun(input),
        },
        emit() {},
      });
      const repeated = await runs.start({
        ...defaults,
        model: {
          async *stream() {
            calls++;
            yield { type: 'finish' };
          },
        },
      });
      assert.equal(repeated.runId, saved.runId);
      assert.equal(repeated.status, 'interrupted');
      await runs.dispose();
      assert.equal(calls, 0);
    } finally {
      if (child && child.exitCode === null && child.signalCode === null) {
        const exited = once(child, 'exit');
        child.kill('SIGKILL');
        await exited;
      }
      await runs?.dispose();
      database?.close();
      assert.ok(resolve(directory).startsWith(resolve(join(tmpdir(), 'limea-harness-'))));
      await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  },
);

test(
  '真实进程中断后推理与正文共同恢复，分块身份保留且旧请求不重放',
  { timeout: 15000 },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'limea-harness-'));
    const databasePath = join(directory, 'limea.sqlite');
    let child: ChildProcess | undefined;
    let database: OpenedDatabase | undefined;
    let runs: RunController | undefined;
    try {
      child = spawn(
        process.execPath,
        ['tests/fixtures/reasoning-interrupt.ts', databasePath, resources],
        { stdio: ['ignore', 'ignore', 'pipe', 'ipc'], windowsHide: true },
      );
      let stderr = '';
      child.stderr!.on('data', (data) => {
        stderr += data;
      });
      const exited = once(child, 'exit');
      const [saved] = await Promise.race([
        once(child, 'message'),
        exited.then(() => {
          throw new Error(stderr || '子进程未保存即退出');
        }),
      ]);
      child.kill('SIGKILL');
      await exited;
      database = await openDatabase({ databasePath, migrationsDirectory: resources });
      const reopened = database as FixtureDatabase;
      const message = reopened.store.getMessage(saved.messageId);
      assert.equal(reopened.store.getRun(saved.runId).status, 'interrupted');
      assert.equal(reopened.store.getRun(saved.runId).errorCode, 'process-interrupted');
      assert.equal(message.content, '崩溃前正文');
      assert.deepEqual(
        message.parts.map(({ partId }) => partId),
        saved.partIds,
      );
      assert.deepEqual(
        message.parts.map(({ kind, text, state }) => [kind, text, state]),
        [
          ['text', '崩溃前正文', 'complete'],
          ['reasoning', '崩溃前可见推理🌱', 'interrupted'],
        ],
      );
      assert.ok(message.parts.every(({ startedAt, endedAt }) => endedAt! >= startedAt));
      let calls = 0;
      runs = createRunController({
        store: {
          beginRun: async (input) => reopened.store.beginRun(input),
          saveOutput: async (input) => reopened.store.saveOutput(input),
          finishRun: async (input) => reopened.store.finishRun(input),
        },
        emit() {},
      });
      const repeated = await runs.start({
        ...defaults,
        requestKey: 'reasoning-interrupted',
        content: '崩溃前输入',
        model: {
          async *stream() {
            calls++;
            yield { type: 'finish' };
          },
        },
      });
      assert.equal(repeated.runId, saved.runId);
      assert.equal(repeated.status, 'interrupted');
      assert.equal(calls, 0);
    } finally {
      if (child && child.exitCode === null && child.signalCode === null) {
        const exited = once(child, 'exit');
        child.kill('SIGKILL');
        await exited;
      }
      await runs?.dispose();
      database?.close();
      assert.ok(resolve(directory).startsWith(resolve(join(tmpdir(), 'limea-harness-'))));
      await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  },
);

test('界面重放早到的增量不重复快照正文，终态和未确认状态停止流展示', () => {
  // 只构造流展示路径用到的字段；重放逻辑不读其余持久化字段。
  const message = {
    messageId: 'output',
    sessionId: 'session',
    runId: 'run',
    content: '你🙂',
    contentLength: 3,
    status: 'partial',
    preview: '你🙂',
    updatedAt: 1,
  } as ChatMessage;
  let messages = [message];
  for (const [offset, delta] of [
    [0, '你'],
    [1, '🙂好'],
    [3, '好'],
  ] as [number, string][])
    messages = applyMessageEvent(
      {
        type: 'output-delta',
        sessionId: 'session',
        runId: 'run',
        messageId: 'output',
        offset,
        delta,
      },
      messages,
    );
  assert.equal(messages[0].content, '你🙂好');
  const complete = applyMessageEvent(
    {
      type: 'run-finished',
      sessionId: 'session',
      runId: 'run',
      messageId: 'output',
      status: 'completed',
    },
    messages,
  );
  assert.equal(complete[0].status, 'complete');
  assert.deepEqual(
    applyMessageEvent(
      {
        type: 'output-delta',
        sessionId: 'session',
        runId: 'run',
        messageId: 'output',
        offset: 4,
        delta: '迟到',
      },
      complete,
    ),
    complete,
  );
  const unconfirmed = applyMessageEvent(
    {
      type: 'run-unconfirmed',
      sessionId: 'session',
      runId: 'run',
      messageId: 'output',
      errorCode: 'conversation-storage-failed',
    },
    messages,
  );
  assert.equal(unconfirmed[0].status, 'interrupted');
  assert.equal(unconfirmed[0].content, '你🙂好');
});

test('轮中切换模型在下一个模型调用生效，工具与图片能力跟随重判', { timeout: 5000 }, async () => {
  await fixture(async ({ create, store, events, terminal }) => {
    const glob: ToolDefinition = {
      name: 'Glob',
      description: '测试用文件查找',
      inputSchema: z.object({ pattern: z.string() }),
      execute: async () => ({
        type: 'glob' as const,
        rootPath: '/',
        files: [],
        visitedEntries: 0,
        matchedFiles: 0,
        scanComplete: true,
        truncated: false,
        truncationReason: null,
      }),
    };
    const readImage: ToolDefinition = {
      name: 'ReadImage',
      description: '测试用图片读取',
      inputSchema: z.object({}),
      execute: async () => {
        throw new Error('不应执行');
      },
    };
    // A 支持工具与图片输入，step0 发起工具调用；切换到 B 后 step1 只保留工具能力。
    const steps: { driver: string; tools: string[] | undefined }[] = [];
    const driverFor = (id: string, images: boolean, first: boolean): ModelDriver => ({
      toolsSupported: true,
      imageInputSupported: images,
      async *stream(input) {
        steps.push({ driver: id, tools: input.tools?.map((tool) => tool.name) });
        if (first) {
          yield { type: 'tool-call', id: 'call-1', name: 'Glob', input: { pattern: '**/*.ts' } };
          yield {
            type: 'finish',
            toolCalls: true,
            responseMessages: [
              {
                role: 'assistant',
                content: [
                  {
                    type: 'tool-call',
                    toolCallId: 'call-1',
                    toolName: 'Glob',
                    input: { pattern: '**/*.ts' },
                  },
                ],
              },
            ],
          };
        } else {
          yield { type: 'text-delta', delta: '切换后回答' };
          yield { type: 'finish' };
        }
      },
    });
    const first = driverFor('A', true, true);
    const second = driverFor('B', false, false);
    // 图片剥离真正生效的位置是 prepareModelMessages 的 imageInputSupported 参数：
    // 探针记录每步收到的能力值，断言跟随新 Driver 从 true 变 false。
    const imageFlags: boolean[] = [];
    // 工具落库走真实数据库存储：queueTool/finishTool 返回的记录形状就是 saveOutput
    // 校验所接受的形状，多步轮次的持久化路径与生产一致。
    const runs = create({
      tools: {
        definitions: [glob, readImage],
        store,
        prepareModelMessages: async (_run, messages, _signal, imageInputSupported) => {
          imageFlags.push(imageInputSupported);
          return messages;
        },
      },
    });
    await runs.start({
      ...defaults,
      model: first,
      workspaceRoot: process.cwd(),
      prepareModel: async (_runId, _plan, stepOrdinal) => (stepOrdinal === 0 ? first : second),
    });
    while (!events.some((event) => event.type === 'run-finished')) await tick();
    assert.equal((await terminal()).status, 'completed');
    assert.deepEqual(steps, [
      { driver: 'A', tools: ['Glob', 'ReadImage'] },
      { driver: 'B', tools: ['Glob'] },
    ]);
    assert.deepEqual(imageFlags, [true, false]);
  });
});

test('工具步骤达到阈值时重新压缩历史并保留本轮工具调用与结果', { timeout: 5000 }, async () => {
  await fixture(async ({ create, store, events, terminal }) => {
    const glob: ToolDefinition = {
      name: 'Glob',
      description: '测试',
      inputSchema: z.object({ pattern: z.string() }),
      execute: async () => ({
        type: 'glob' as const,
        rootPath: '/',
        files: [],
        visitedEntries: 0,
        matchedFiles: 0,
        scanComplete: true,
        truncated: false,
        truncationReason: null,
      }),
    };
    const requests: StreamInput[] = [];
    let historyLoads = 0;
    const model: ModelDriver = {
      contextWindow: 100,
      toolsSupported: true,
      async *stream(input) {
        requests.push(input);
        if (requests.length === 1) {
          yield { type: 'tool-call', id: 'call-compact', name: 'Glob', input: { pattern: '*' } };
          yield {
            type: 'finish',
            toolCalls: true,
            usage: {
              inputTokens: 78,
              outputTokens: 5,
              totalTokens: 83,
              reasoningTokens: null,
              cacheReadTokens: null,
              cacheWriteTokens: null,
            },
          };
        } else {
          yield { type: 'text-delta', delta: '完成' };
          yield { type: 'finish' };
        }
      },
    };
    const runs = create({
      tools: { definitions: [glob], store },
      readModelPreferences: async () => ({
        timeoutMs: 300000,
        retryCount: 0,
        contextCompactThresholdPercent: 80,
      }),
    });
    await runs.start({
      ...defaults,
      model,
      workspaceRoot: process.cwd(),
      loadHistory: async (_id, context) => {
        historyLoads++;
        if (historyLoads === 1) return [{ role: 'user', content: '旧历史' }];
        assert.ok((context.observedTokens ?? 0) >= 80);
        return [{ role: 'user', content: '历史摘要' }];
      },
    });
    while (!events.some((event) => event.type === 'run-finished')) await tick();
    assert.equal((await terminal()).status, 'completed');
    assert.equal(historyLoads, 2);
    const replay = requests[1]!.messages;
    assert.equal(replay[0]?.content, '历史摘要');
    assert.equal(replay[1]?.content, '本次输入');
    assert.equal(replay[2]?.role, 'assistant');
    assert.equal(replay[3]?.role, 'tool');
  });
});

for (const scenario of ['切换小窗口模型', '供应商未返回用量'] as const) {
  test(`工具步骤${scenario}时仍会检查上下文`, { timeout: 5000 }, async () => {
    await fixture(async ({ create, store, events, terminal }) => {
      const glob: ToolDefinition = {
        name: 'Glob',
        description: '测试',
        inputSchema: z.object({ pattern: z.string() }),
        execute: async () => ({
          type: 'glob' as const,
          rootPath: '/',
          files: [],
          visitedEntries: 0,
          matchedFiles: 0,
          scanComplete: true,
          truncated: false,
          truncationReason: null,
        }),
      };
      let historyLoads = 0;
      const requests: StreamInput[] = [];
      const next: ModelDriver = {
        contextWindow: 100,
        toolsSupported: true,
        async *stream(input) {
          requests.push(input);
          yield { type: 'text-delta', delta: '完成' };
          yield { type: 'finish' };
        },
      };
      const first: ModelDriver = {
        contextWindow: scenario === '切换小窗口模型' ? 100000 : 100,
        toolsSupported: true,
        async *stream(input) {
          requests.push(input);
          if (requests.length === 1) {
            yield { type: 'tool-call', id: 'call-1', name: 'Glob', input: { pattern: '*' } };
            yield { type: 'finish', toolCalls: true };
          } else {
            yield { type: 'text-delta', delta: '完成' };
            yield { type: 'finish' };
          }
        },
      };
      const runs = create({ tools: { definitions: [glob], store } });
      await runs.start({
        ...defaults,
        model: first,
        workspaceRoot: process.cwd(),
        prepareModel: async (_runId, _plan, step) =>
          step === 0 || scenario === '供应商未返回用量' ? first : next,
        loadHistory: async (_id, context) => {
          historyLoads++;
          if (historyLoads === 1) return [{ role: 'user', content: '旧历史'.repeat(100) }];
          assert.ok((context.observedTokens ?? 0) >= 80);
          return [{ role: 'user', content: '历史摘要' }];
        },
      });
      while (!events.some((event) => event.type === 'run-finished')) await tick();
      assert.equal((await terminal()).status, 'completed');
      assert.equal(historyLoads, 2);
      assert.equal(requests[1]!.messages[0]?.content, '历史摘要');
      assert.equal(requests[1]!.messages.at(-1)?.role, 'tool');
    });
  });
}

test('无工作区的单步轮次只在首步解析一次模型', { timeout: 5000 }, async () => {
  await fixture(async ({ create, events, terminal }) => {
    const ordinals: number[] = [];
    const model: ModelDriver = {
      async *stream() {
        yield { type: 'text-delta', delta: '答' };
        yield { type: 'finish' };
      },
    };
    const runs = create();
    await runs.start({
      ...defaults,
      model,
      prepareModel: async (_runId, _plan, stepOrdinal = 0) => {
        ordinals.push(stepOrdinal);
        return model;
      },
    });
    while (!events.some((event) => event.type === 'run-finished')) await tick();
    assert.equal((await terminal()).status, 'completed');
    assert.deepEqual(ordinals, [0]);
  });
});

test('Team 私聊请求按角色可用技能和既有读取限制提供独立的技能提示', async (t) => {
  const offering = getOfferingsOfProvider('deepseek').find(
    (record) => record.apiModelId === 'deepseek-v4-pro',
  );
  assert.ok(offering);
  const connection = {
    offeringId: offering.id,
    apiKey: 'team-skill-test-only',
    protocol: 'chat-completions',
    baseURL: 'http://127.0.0.1:8199/custom',
    settings: { maxOutputTokens: 128 },
  } as const;
  const neverLoad = async () => {
    throw new Error('本轮只检查模型请求');
  };
  const workSkill = createSkillTool({ load: neverLoad });
  const teamSkill = createTeamSkillTool({ load: neverLoad });
  const install: ToolDefinition = {
    name: 'InstallSkill',
    description: 'Install a skill for this role.',
    inputSchema: z.object({ name: z.string() }),
    execute: neverLoad,
  };

  for (const [scenario, available, offerInstall, alreadyRead, teamNotice] of [
    ['无可用技能时只提供安装', false, true, false, false],
    ['无安装工具时仍提示读取技能', true, false, false, false],
    ['已读取本机文件后不再开放技能', true, true, true, false],
    ['团队来信不查询或开放角色技能', true, true, false, true],
  ] as const) {
    await t.test(scenario, { timeout: 5000 }, () =>
      fixture(async ({ store, create, terminal }) => {
        const sessionId = 'team-dm-skill-request-test';
        await store.createSession({ sessionId, title: '团队私聊', conversationMode: 'chat' });
        const requests: {
          tools?: { function: { name: string; description: string } }[];
          messages: { role: string; content: string }[];
        }[] = [];
        const variant = teamNotice ? 'team-notice' : 'team-direct';
        const model = await createModelDriver(
          connection,
          undefined,
          {
            fetch: async (_url, init) => {
              requests.push(JSON.parse(String(init?.body)));
              return new Response(protocolStream(connection.protocol), {
                headers: { 'content-type': 'text/event-stream' },
              });
            },
          },
          undefined,
          undefined,
          undefined,
          undefined,
          available
            ? [
                {
                  name: 'role-example',
                  description: 'Role skill for this private conversation',
                  source: 'user',
                  directory: 'private-skill-root',
                  skillFilePath: 'private-skill-root/SKILL.md',
                  references: [],
                  scripts: [],
                  assets: [],
                  modelInvocable: true,
                  userInvocable: true,
                  enabled: true,
                },
              ]
            : [],
          'chat',
          variant,
        );
        const snapshotLookups: string[] = [];
        const runs = create({
          tools: {
            definitions: offerInstall ? [workSkill, install] : [workSkill],
            teamSkillDefinition: async ({ runId }) => {
              snapshotLookups.push(runId);
              return available ? teamSkill : undefined;
            },
            teamReadResult: async () => alreadyRead,
            store,
          },
        });
        const run = await runs.start({
          ...defaults,
          sessionId,
          requestKey: teamNotice ? 'team-letter:skill-request-test' : randomUUID(),
          content: 'Hello',
          conversationMode: 'chat',
          model,
        });
        assert.equal((await terminal()).status, 'completed');
        assert.equal(requests.length, 1);
        const request = requests[0]!;
        const skillOffered = available && !alreadyRead && !teamNotice;
        const installOffered = offerInstall && !alreadyRead && !teamNotice;
        assert.deepEqual(snapshotLookups, alreadyRead || teamNotice ? [] : [run.runId]);
        assert.deepEqual(
          (request.tools ?? []).map((tool) => tool.function.name),
          [...(skillOffered ? ['Skill'] : []), ...(installOffered ? ['InstallSkill'] : [])],
        );
        const instructions = request.messages
          .filter((message) => message.role === 'system')
          .map((message) => message.content)
          .join('\n');
        assert.equal(instructions.includes('To use an installed skill, call Skill'), skillOffered);
        assert.equal(instructions.includes('Use InstallSkill'), installOffered);
        assert.equal(instructions.includes('role-example'), skillOffered);
        assert.equal(instructions.includes('## Available role skills'), skillOffered);
        assert.doesNotMatch(instructions, /private-skill-root|skill:\/\/|## Available skills/i);
        if (skillOffered) {
          const description = request.tools?.[0]?.function.description ?? '';
          assert.match(description, /reference/i);
          assert.doesNotMatch(description, /plugin-id:|directory/i);
        }
      }),
    );
  }
});

test('模型不支持工具调用时即便绑定工作区也只运行单步', { timeout: 5000 }, async () => {
  await fixture(async ({ create, store, events, terminal }) => {
    const ordinals: number[] = [];
    const model: ModelDriver = {
      toolsSupported: false,
      async *stream(input) {
        // 无工具能力即不注入工具定义，模型无从发起工具调用。
        assert.equal(input.tools, undefined);
        yield { type: 'text-delta', delta: '答' };
        yield { type: 'finish' };
      },
    };
    const runs = create({ tools: { definitions: [], store } });
    await runs.start({
      ...defaults,
      model,
      workspaceRoot: process.cwd(),
      prepareModel: async (_runId, _plan, stepOrdinal = 0) => {
        ordinals.push(stepOrdinal);
        return model;
      },
    });
    while (!events.some((event) => event.type === 'run-finished')) await tick();
    assert.equal((await terminal()).status, 'completed');
    assert.deepEqual(ordinals, [0]);
  });
});

test(
  '步边界解析：连接或档位变化重建 Driver，无变化与解析失败复用上一步',
  { timeout: 5000 },
  async () => {
    await fixture(async ({ create, store, events }) => {
      const created: { offeringId: string; level?: string }[] = [];
      let resolved: { connection: ChatModelConnection; reasoningLevel?: string } | null = null;
      const baseConnection: ChatModelConnection = {
        offeringId: 'test/model',
        apiKey: 'fake',
      };
      const otherConnection: ChatModelConnection = {
        offeringId: 'other/model',
        apiKey: 'fake',
      };
      const model: ModelDriver = {
        async *stream() {
          yield { type: 'text-delta', delta: '答' };
          yield { type: 'finish' };
        },
      };
      const realRuns = create();
      const started: { prepareModel?: NonNullable<StartRun['prepareModel']> }[] = [];
      const runs = {
        ...realRuns,
        start: (input: StartRun) => {
          started.push(input);
          return realRuns.start(input);
        },
      } as RunController;
      const service = createChatService({
        conversations: store as ConversationStore,
        runs,
        characterSnapshots: true,
        resolveStepModel: async () => resolved,
        createModelDriver: async (connection, reasoningLevel) => {
          created.push({ offeringId: connection.offeringId, level: reasoningLevel });
          return model;
        },
      });
      await service.startRun(
        { sessionId: null, requestKey: 'step-model', content: '问' },
        baseConnection,
      );
      while (!events.some((event) => event.type === 'run-finished')) await tick();
      const prepareModel = started[0].prepareModel!;
      // 提交创建一次 + 首步快照重建一次，这是当前的成本基线。
      assert.deepEqual(created, [
        { offeringId: 'test/model', level: undefined },
        { offeringId: 'test/model', level: undefined },
      ]);
      // 解析失败（宿主超时或异常）：复用上一步 Driver，不重建。
      resolved = null;
      await prepareModel('run', undefined, 1);
      assert.equal(created.length, 2);
      // 连接与档位都未变化：复用。
      resolved = { connection: { ...baseConnection } };
      await prepareModel('run', undefined, 2);
      assert.equal(created.length, 2);
      // 连接变化：重建。
      resolved = { connection: otherConnection };
      await prepareModel('run', undefined, 3);
      assert.equal(created.length, 3);
      assert.deepEqual(created.at(-1), { offeringId: 'other/model', level: undefined });
      // 仅档位变化：重建。
      resolved = { connection: { ...otherConnection }, reasoningLevel: 'high' };
      await prepareModel('run', undefined, 4);
      assert.equal(created.length, 4);
      assert.deepEqual(created.at(-1), { offeringId: 'other/model', level: 'high' });
      // 逐字段比对：任一连接字段变化都应重建（同一模型换钥、换协议、换网关等）。
      const variations: { note: string; connection: ChatModelConnection }[] = [
        { note: 'apiKey 轮换应重建', connection: { ...otherConnection, apiKey: 'rotated' } },
        { note: '协议变化应重建', connection: { ...otherConnection, protocol: 'responses' } },
        {
          note: '网关地址变化应重建',
          connection: { ...otherConnection, baseURL: 'https://proxy.example' },
        },
        {
          note: '托管搜索开关应重建',
          connection: { ...otherConnection, nativeWebSearch: true },
        },
        {
          note: '调用参数变化应重建',
          connection: { ...otherConnection, settings: { temperature: 0.2 } },
        },
      ];
      for (const { note, connection } of variations) {
        const before = created.length;
        resolved = { connection };
        await prepareModel('run', undefined, 5);
        assert.equal(created.length, before + 1, note);
      }
    });
  },
);

test(
  'Chat 依据持久模式筛选工具，误调用办公工具被拒绝且不污染 Work',
  { timeout: 5000 },
  async () => {
    await fixture(async ({ database, create, store, events }) => {
      database.store.createSession({
        sessionId: 'chat-mode',
        title: '聊天',
        conversationMode: 'chat',
      });
      let executions = 0;
      const definitions: ToolDefinition[] = ['Read', 'Write', 'shell', 'Automation'].map(
        (name) => ({
          name: name as ToolDefinition['name'],
          description: '边界测试',
          inputSchema: z.object({}),
          execute: async () => {
            executions++;
            throw new Error('不应执行');
          },
        }),
      );
      const requests: string[][] = [];
      const model: ModelDriver = {
        toolsSupported: true,
        async *stream(input) {
          requests.push(input.tools?.map((tool) => tool.name) ?? []);
          if (requests.length === 1)
            yield { type: 'tool-call', id: 'forbidden', name: 'shell', input: {} };
          else yield { type: 'text-delta', delta: '工作回答' };
          yield { type: 'finish' };
        },
      };
      const runs = create({ tools: { definitions, store } });
      // 不传 mode，仍必须按存储中的 Chat 执行，不能回落到 Work 的工具集。
      await runs.start({
        ...defaults,
        sessionId: 'chat-mode',
        workspaceRoot: process.cwd(),
        model,
      });
      while (!events.some((event) => event.type === 'run-finished')) await tick();
      assert.equal(
        database.store.getRun(events.find((event) => event.type === 'run-finished')!.runId)
          .errorCode,
        'tool-unavailable',
      );
      await runs.start({
        ...defaults,
        requestKey: 'work-after-chat',
        workspaceRoot: process.cwd(),
        model,
      });
      while (events.filter((event) => event.type === 'run-finished').length < 2) await tick();
      assert.deepEqual(requests, [
        ['Read', 'Write'],
        ['Read', 'Write', 'shell', 'Automation'],
      ]);
      assert.equal(executions, 0);
      assert.equal(definitions.length, 4);
    });
  },
);

test(
  'TeamDirect Chat 仅在用户轮次且未读本机文件前暴露动态插件工具',
  { timeout: 5000 },
  async () => {
    await fixture(async ({ database, create, store, events }) => {
      const sessionId = 'team-dm-role-a';
      database.store.createSession({
        sessionId,
        title: '团队成员私聊',
        conversationMode: 'chat',
      });
      const pluginToolName = 'plugin_3540bc67aaf4a7ad_search';
      let hasRead = false;
      const readTool: ToolDefinition = {
        name: 'Read',
        description: 'Read local file',
        inputSchema: z.object({ file_path: z.string() }),
        execute: async () => {
          hasRead = true;
          return {
            type: 'text',
            filePath: 'notes.txt',
            content: 'file',
            startLine: 1,
            endLine: 1,
            nextOffset: null,
            truncated: false,
            truncationReason: null,
            isPartialView: false,
            sizeBytes: 4,
            mtimeMs: 0,
          };
        },
      };
      const pluginTool: ToolDefinition = {
        name: pluginToolName,
        description: 'Notion search',
        inputSchema: z.object({}),
        execute: async () => ({
          type: 'plugin',
          pluginId: 'connectors.notion',
          toolId: 'search',
          title: '搜索',
          data: {},
        }),
      };
      const requests: string[][] = [];
      let step = 0;
      const userModel: ModelDriver = {
        toolsSupported: true,
        async *stream(input) {
          requests.push(input.tools?.map((tool) => tool.name) ?? []);
          step++;
          if (step === 1)
            yield {
              type: 'tool-call',
              id: 'read-local',
              name: 'Read',
              input: { file_path: 'notes.txt' },
            };
          else yield { type: 'text-delta', delta: '完成' };
          yield { type: 'finish' };
        },
      };
      const hostModel: ModelDriver = {
        toolsSupported: true,
        async *stream(input) {
          requests.push(input.tools?.map((tool) => tool.name) ?? []);
          yield { type: 'text-delta', delta: '定时回复' };
          yield { type: 'finish' };
        },
      };
      const runs = create({
        tools: {
          definitions: [readTool],
          teamReadDefinitions: { Read: readTool },
          teamReadResult: async () => hasRead,
          dynamicDefinitions: () => [pluginTool],
          store,
        },
      });
      // 1. 宿主触发轮次：不暴露插件工具
      await runs.start({
        ...defaults,
        sessionId,
        conversationMode: 'chat',
        requestKey: 'team-schedule:slot-1',
        model: hostModel,
      });
      while (events.filter((event) => event.type === 'run-finished').length < 1) await tick();
      assert.equal(requests[0]?.includes(pluginToolName), false);

      // 2. 用户亲自发起轮次：首步暴露插件工具，调用 Read 后下一步不再暴露插件工具
      await runs.start({
        ...defaults,
        sessionId,
        conversationMode: 'chat',
        requestKey: '11111111-1111-4111-8111-111111111111',
        model: userModel,
      });
      while (events.filter((event) => event.type === 'run-finished').length < 2) await tick();
      assert.equal(requests[1]?.includes(pluginToolName), true);
      assert.equal(requests[2]?.includes(pluginToolName), false);
    });
  },
);
