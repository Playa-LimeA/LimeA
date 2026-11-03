import assert from 'node:assert/strict';
import test from 'node:test';
import { APICallError } from 'ai';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { getOfferingsOfProvider } from '@limea/model-catalog';
import { createRunController } from '../../../out/execution/harness/index.js';
import type { RunController, RunEvent, StartRun } from '../../../out/execution/harness/index.js';
import type { ModelAttemptStore } from '../../../out/execution/harness/ports/model-attempt-store.js';
import type { RunRecord } from '../../../out/execution/harness/ports/run-store.js';
import { createModelDriver } from '../../../out/execution/backend/bootstrap/model-driver.js';
import type { ChatModelConnection } from '../../../out/execution/application/conversations/chat-service.js';
import { openDatabase } from '../../../out/storage/infrastructure/database/open-database.js';
import { protocolStream } from '../../../tests/fixtures/model-protocol-stream.ts';
import { readProtocolStream } from '../../../tests/fixtures/read-protocol-stream.ts';
import { createFileReader } from '../../../out/execution/infrastructure/filesystem/file-reader.js';
import { createReadTool } from '../../../out/execution/harness/tools/builtin/read.js';
import { emptyModelResponse } from '../../../out/execution/shared/contracts/model-attempts.js';
import type { ModelAttempt } from '../../../out/execution/shared/contracts/model-attempts.js';
import { createModelFailureCapture } from '../../../out/execution/integrations/models/model-failure.js';

type OpenedDatabase = Awaited<ReturnType<typeof openDatabase>>;
// fixture 仓储把数据库的同步方法包成异步转发，键与签名同数据库仓储一一对应。
type AsyncStore = {
  [K in keyof OpenedDatabase['store']]: (
    ...args: Parameters<OpenedDatabase['store'][K]>
  ) => Promise<Awaited<ReturnType<OpenedDatabase['store'][K]>>>;
};
type ControllerOverrides = Partial<
  Pick<Parameters<typeof createRunController>[0], 'tools' | 'onDiagnostic' | 'readModelPreferences'>
>;
// end 只在终态事件 resolve；run-unconfirmed 没有 status 字段，类型上补可选的
// undefined 占位，让断言处无需逐个收窄。
type TerminalEvent =
  | Extract<RunEvent, { type: 'run-finished' }>
  | (Extract<RunEvent, { type: 'run-unconfirmed' }> & { status?: undefined });
type FixtureContext = {
  store: AsyncStore;
  db: OpenedDatabase;
  runs: RunController;
  events: RunEvent[];
  directory: string;
  setObserver: (value: (event: RunEvent) => void) => void;
  end: Promise<TerminalEvent>;
  start: (
    fetch: typeof globalThis.fetch,
    override?: Partial<ChatModelConnection>,
    runOptions?: Partial<StartRun>,
  ) => Promise<RunRecord>;
};

const offering =
  getOfferingsOfProvider('deepseek').find((item) => item.lifecycle === 'active') ??
  getOfferingsOfProvider('deepseek')[0];
const connection = {
  offeringId: offering.id,
  apiKey: 'private-retry-key',
  protocol: 'chat-completions',
  baseURL: 'https://example.test',
} satisfies ChatModelConnection;

async function fixture(
  action: (context: FixtureContext) => Promise<void>,
  policy: { baseDelayMs?: number; timeoutMs?: number } = { baseDelayMs: 1, timeoutMs: 2000 },
  transformAttempts: (store: AsyncStore) => ModelAttemptStore = (store) => store,
  controllerOptions: (store: AsyncStore) => ControllerOverrides = () => ({}),
) {
  const directory = await mkdtemp(join(tmpdir(), 'limea-model-retry-'));
  let db: OpenedDatabase | undefined;
  let runs: RunController | undefined;
  try {
    db = await openDatabase({
      databasePath: join(directory, 'test.sqlite'),
      migrationsDirectory: resolve('src/infrastructure/database/migrations'),
    });
    db.store.createSession({ sessionId: 'session', title: 'retry' });
    const store = Object.fromEntries(
      Object.entries(db.store)
        .filter(([, value]) => typeof value === 'function')
        .map(([key, value]) => [
          key,
          async (...args: unknown[]) => (value as (...a: unknown[]) => unknown)(...args),
        ]),
    ) as unknown as AsyncStore;
    const end = Promise.withResolvers<TerminalEvent>();
    const events: RunEvent[] = [];
    let observer: (event: RunEvent) => void = () => {};
    const overrides = controllerOptions(store);
    const controller = createRunController({
      store,
      attempts: transformAttempts(store),
      retryPolicy: policy,
      ...overrides,
      emit: (event) => {
        events.push(event);
        observer(event);
        if (event.type === 'run-finished' || event.type === 'run-unconfirmed') end.resolve(event);
      },
    });
    runs = controller;
    await action({
      store,
      db,
      runs: controller,
      events,
      directory,
      setObserver: (value) => {
        observer = value;
      },
      end: end.promise,
      start: async (fetch, override = {}, runOptions = {}) =>
        controller.start({
          sessionId: 'session',
          requestKey: 'request',
          content: '输入内容',
          loadHistory: async () => [],
          ...runOptions,
          model: await createModelDriver({ ...connection, ...override }, undefined, {
            fetch,
            onDiagnostic: overrides.onDiagnostic,
          }),
        } as StartRun),
    });
  } finally {
    await runs?.dispose().catch(() => {});
    db?.close();
    assert.ok(resolve(directory).startsWith(resolve(join(tmpdir(), 'limea-model-retry-'))));
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

for (const scenario of [
  {
    name: '截断正文',
    chunks: ['已生成一部分'],
    reasoning: undefined,
    reason: 'length',
    code: 'model-output-limit',
  },
  {
    name: '只有思考且耗尽额度',
    chunks: [],
    reasoning: '分析到预算耗尽',
    reason: 'length',
    code: 'model-output-limit',
  },
  {
    name: '只有思考正常结束',
    chunks: [],
    reasoning: '只有分析',
    reason: 'stop',
    code: 'model-empty-response',
  },
  {
    name: '完全空响应',
    chunks: [],
    reasoning: undefined,
    reason: 'stop',
    code: 'model-empty-response',
  },
])
  test(`${scenario.name}保存失败与结束原因，不自动重放请求`, async () => {
    await fixture(async ({ start, end, store, db, directory }) => {
      let calls = 0;
      const run = await start(async () => {
        calls++;
        return new Response(
          protocolStream('chat-completions', {
            chunks: scenario.chunks,
            reasoning: scenario.reasoning,
          }).replace('"finish_reason":"stop"', `"finish_reason":"${scenario.reason}"`),
          { headers: { 'content-type': 'text/event-stream' } },
        );
      });
      assert.equal((await end).status, 'failed');
      assert.equal(calls, 1);
      assert.equal((await store.getRun(run.runId))!.errorCode, scenario.code);
      const [attempt] = await store.listModelAttempts({ sessionId: 'session', runId: run.runId });
      assert.equal(attempt.status, 'failed');
      assert.equal(attempt.finishReason, scenario.reason);
      assert.equal(attempt.rawFinishReason, scenario.reason);
      assert.equal(attempt.failure?.retryable, false);
      assert.equal(attempt.usage?.outputTokens, 3);
      const message = await store.getMessage(run.outputMessageId);
      assert.equal(message!.content, scenario.chunks.join(''));
      if (scenario.reasoning)
        assert.ok(
          message!.parts.some((p) => p.kind === 'reasoning' && p.text === scenario.reasoning),
        );
      // 重新打开数据库核对：诊断字段沿已有 payload 保存，不需要增加迁移编号。
      const reopened = await openDatabase({
        databasePath: join(directory, 'test.sqlite'),
        migrationsDirectory: resolve('src/infrastructure/database/migrations'),
      });
      try {
        assert.equal(
          reopened.store.listModelAttempts({ sessionId: 'session', runId: run.runId })[0]!
            .finishReason,
          scenario.reason,
        );
        assert.equal(db.store.getRun(run.runId)!.status, 'failed');
      } finally {
        reopened.close();
      }
    });
  });

function busy(status = 503, code = 'service_unavailable_error') {
  return new Response(
    JSON.stringify({ error: { message: 'private-retry-key 输入内容 busy', code } }),
    { status, headers: { 'content-type': 'application/json', 'x-request-id': 'request-safe' } },
  );
}

test('自定义重试次数在运行开始时固定，并持久保存到每次请求', async () => {
  let preferences = { timeoutMs: 300_000, retryCount: 5 };
  await fixture(
    async ({ start, end, store }) => {
      let calls = 0;
      const run = await start(async () => {
        calls++;
        preferences = { timeoutMs: 60_000, retryCount: 0 };
        return calls <= 5
          ? busy()
          : new Response(protocolStream('chat-completions', { chunks: ['完成'] }), {
              headers: { 'content-type': 'text/event-stream' },
            });
      });
      assert.equal((await end).status, 'completed');
      const attempts = await store.listModelAttempts({ sessionId: 'session', runId: run.runId });
      assert.equal(calls, 6);
      assert.deepEqual(
        attempts.map((item) => item.attempt),
        [1, 2, 3, 4, 5, 6],
      );
      assert.ok(attempts.every((item) => item.maxAttempts === 6));
      assert.equal((await store.getModelRetryState(run.runId)).maxAttempts, 6);
    },
    { baseDelayMs: 1, timeoutMs: 2_000 },
    undefined,
    () => ({ readModelPreferences: async () => ({ ...preferences }) }),
  );
});

test('关闭重试后临时错误只请求一次', async () =>
  fixture(
    async ({ start, end, store }) => {
      let calls = 0;
      const run = await start(async () => {
        calls++;
        return busy();
      });
      assert.equal((await end).status, 'failed');
      assert.equal(calls, 1);
      const [attempt] = await store.listModelAttempts({ sessionId: 'session', runId: run.runId });
      assert.equal(attempt.maxAttempts, 1);
      assert.equal((await store.getModelRetryState(run.runId)).stopReason, 'exhausted');
    },
    undefined,
    undefined,
    () => ({ readModelPreferences: async () => ({ timeoutMs: 300_000, retryCount: 0 }) }),
  ));

test('模型步骤使用用户设置的时限', async () => {
  const budgets: number[] = [];
  await fixture(
    async ({ start, end }) => {
      await start(
        async () =>
          new Response(protocolStream('chat-completions', { chunks: ['完成'] }), {
            headers: { 'content-type': 'text/event-stream' },
          }),
      );
      assert.equal((await end).status, 'completed');
      assert.equal(budgets.length, 1);
      assert.ok(budgets[0]! <= 600_000 && budgets[0]! > 590_000);
    },
    {},
    undefined,
    () => ({
      readModelPreferences: async () => ({ timeoutMs: 600_000, retryCount: 2 }),
      onDiagnostic(event, detail) {
        if (event === 'sdk.start') budgets.push((detail as { timeoutMs: number }).timeoutMs);
      },
    }),
  );
});

test('503 两次后成功，同一步记录三次尝试，正文不重复且安全详情可查询', async () =>
  fixture(async ({ start, end, store, events }) => {
    let calls = 0;
    const run = await start(async () =>
      ++calls < 3
        ? busy()
        : new Response(protocolStream('chat-completions', { chunks: ['恢复完成'] }), {
            headers: { 'content-type': 'text/event-stream' },
          }),
    );
    const terminal = await end;
    assert.equal(terminal.status, 'completed');
    assert.equal(calls, 3);
    const attempts = await store.listModelAttempts({ sessionId: 'session', runId: run.runId });
    assert.deepEqual(
      attempts.map((item) => item.status),
      ['failed', 'failed', 'succeeded'],
    );
    assert.equal(new Set(attempts.map((item) => item.stepId)).size, 1);
    assert.equal((await store.getMessage(run.outputMessageId)).content, '恢复完成');
    const detail = await store.getModelAttempt({
      sessionId: 'session',
      attemptId: attempts[0].attemptId,
    });
    assert.equal(detail.response.statusCode, 503);
    assert.match(detail.response.body, /redacted/);
    assert.doesNotMatch(JSON.stringify(detail), /private-retry-key|输入内容/);
    assert.equal(
      await store.getModelAttempt({ sessionId: 'other', attemptId: attempts[0].attemptId }),
      null,
    );
    assert.equal(
      events.filter(
        (event) => event.type === 'model-request-updated' && event.state.state === 'waiting',
      ).length,
      2,
    );
  }));

test('次数耗尽仍保存第三次失败；最后一次认证失败保留真实分类', async () =>
  fixture(async ({ start, end, store }) => {
    let calls = 0;
    const run = await start(async () => (++calls < 3 ? busy() : busy(401, 'invalid_api_key')));
    assert.equal((await end).status, 'failed');
    assert.equal(calls, 3);
    const attempts = await store.listModelAttempts({ sessionId: 'session', runId: run.runId });
    assert.equal(attempts.length, 3);
    assert.equal(attempts[2].response.statusCode, 401);
    assert.equal(attempts[2].failure.category, 'authentication');
    assert.equal((await store.getModelRetryState(run.runId)).category, 'authentication');
  }));

test('限流中的额度耗尽不重试', async () =>
  fixture(async ({ start, end, store }) => {
    let calls = 0;
    const run = await start(async () => {
      calls++;
      return busy(429, 'insufficient_quota');
    });
    assert.equal((await end).status, 'failed');
    assert.equal(calls, 1);
    assert.equal((await store.getModelRetryState(run.runId)).category, 'quota');
  }));

test('合法等待建议超过剩余预算，不缩短服务端要求也不发第二个请求', async () =>
  fixture(async ({ start, end, store }) => {
    let calls = 0;
    const run = await start(async () => {
      calls++;
      const response = busy();
      response.headers.set('retry-after', '30');
      return response;
    });
    assert.equal((await end).status, 'failed');
    assert.equal(calls, 1);
    assert.equal((await store.getModelRetryState(run.runId)).stopReason, 'wait-budget');
  }));

test('等待期间取消，保留已失败尝试且没有第二个请求', async () =>
  fixture(
    async ({ start, end, events, runs, store }) => {
      let calls = 0;
      const run = await start(async () => {
        calls++;
        return busy();
      });
      while (
        !events.some(
          (event) => event.type === 'model-request-updated' && event.state.state === 'waiting',
        )
      )
        await new Promise((resolve) => setTimeout(resolve, 1));
      runs.cancel(run.runId);
      assert.equal((await end).status, 'cancelled');
      assert.equal(calls, 1);
      assert.equal(
        (await store.listModelAttempts({ sessionId: 'session', runId: run.runId })).length,
        1,
      );
      assert.equal(
        events.filter((event) => event.type === 'model-request-updated').at(-1)!.state.state,
        'cancelled',
      );
    },
    { baseDelayMs: 500, timeoutMs: 2000 },
  ));

test('实际 HTTP 200 的流内过载可重试，不伪造成 503 或留下空分块', async () =>
  fixture(async ({ start, end, store }) => {
    let calls = 0;
    const prelude = protocolStream('chat-completions', { chunks: [], finish: false });
    const streamError =
      'data: ' + JSON.stringify({ error: { type: 'overloaded_error', message: 'busy' } }) + '\n\n';
    const run = await start(
      async () =>
        new Response(++calls === 1 ? prelude + streamError : protocolStream('chat-completions'), {
          headers: { 'content-type': 'text/event-stream' },
        }),
    );
    assert.equal((await end).status, 'completed');
    assert.equal(calls, 2);
    const attempts = await store.listModelAttempts({ sessionId: 'session', runId: run.runId });
    assert.equal(attempts[0].response.statusCode, 200);
    assert.equal(attempts[0].failure.category, 'server');
    assert.equal(attempts[0].outputCommitted, false);
    const message = await store.getMessage(run.outputMessageId);
    assert.equal(message.content, '你好🌱');
    assert.equal(message.parts.filter((part) => part.kind === 'text').length, 1);
  }));

for (const reasoning of [false, true])
  test(`已有${reasoning ? '思考' : '正文'}后断流，保留内容且禁止重试`, async () =>
    fixture(async ({ start, end, store }) => {
      let calls = 0;
      const prefix = protocolStream('chat-completions', {
        chunks: reasoning ? [] : ['已生成'],
        reasoning: reasoning ? '先分析' : undefined,
        finish: false,
      });
      const run = await start(async () => {
        calls++;
        return new Response(
          prefix +
            'data: ' +
            JSON.stringify({ error: { type: 'overloaded_error', message: 'busy' } }) +
            '\n\n',
          { headers: { 'content-type': 'text/event-stream' } },
        );
      });
      assert.equal((await end).status, 'failed');
      assert.equal(calls, 1);
      assert.equal((await store.getModelRetryState(run.runId)).stopReason, 'output-committed');
      assert.ok(
        (await store.getMessage(run.outputMessageId)).parts.some(
          (part) =>
            part.kind === (reasoning ? 'reasoning' : 'text') &&
            part.text === (reasoning ? '先分析' : '已生成'),
        ),
      );
    }));

test('等待状态写入失败不发第二个请求，已保存失败记录可核对', async () =>
  fixture(
    async ({ start, end, store, events }) => {
      let calls = 0;
      const run = await start(async () => {
        calls++;
        return busy();
      });
      assert.equal((await end).status, 'failed');
      assert.equal(calls, 1);
      assert.equal(
        (await store.listModelAttempts({ sessionId: 'session', runId: run.runId })).length,
        1,
      );
      assert.equal(
        events.some(
          (event) => event.type === 'model-request-updated' && event.state.state === 'waiting',
        ),
        false,
      );
      assert.equal((await store.getModelRetryState(run.runId)).state, 'interrupted');
    },
    undefined,
    (store) => ({
      ...store,
      saveModelRetryState: async (value) => {
        if (value.state === 'waiting') throw new Error('storage unavailable');
        return store.saveModelRetryState(value);
      },
    }),
  ));

test('共享步骤截止在等待中触发，直接超时且没有第二个请求', async () =>
  fixture(
    async ({ start, end, store, setObserver }) => {
      let calls = 0;
      setObserver((event) => {
        if (event.type === 'model-request-updated' && event.state.state === 'waiting') {
          // 模拟主线程停顿，确保截止发生在等待计划已经确认之后。
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 180);
        }
      });
      const run = await start(async () => {
        calls++;
        return busy();
      });
      assert.equal((await end).status, 'failed');
      assert.equal(calls, 1);
      assert.equal((await store.getModelRetryState(run.runId)).state, 'timeout');
    },
    { baseDelayMs: 20, timeoutMs: 150 },
  ));

test('保留清理保护重试中的失败正文，确认终态后只移除正文', async () =>
  fixture(
    async ({ start, end, store, events, runs }) => {
      const run = await start(async () => busy());
      while (
        !events.some(
          (event) => event.type === 'model-request-updated' && event.state.state === 'waiting',
        )
      )
        await new Promise((resolve) => setTimeout(resolve, 1));
      const future = Date.now() + 31 * 24 * 60 * 60 * 1000;
      assert.equal(await store.pruneModelAttemptBodies({ now: future }), 0);
      runs.cancel(run.runId);
      await end;
      assert.equal(await store.pruneModelAttemptBodies({ now: future }), 1);
      const [attempt] = await store.listModelAttempts({ sessionId: 'session', runId: run.runId });
      const detail = await store.getModelAttempt({
        sessionId: 'session',
        attemptId: attempt.attemptId,
      });
      assert.equal(detail.response.body, null);
      assert.equal(detail.response.bodyClearedAt, future);
      assert.equal(detail.response.statusCode, 503);
      assert.equal(detail.failure.category, 'server');
    },
    { baseDelayMs: 500, timeoutMs: 2000 },
  ));

for (const protocol of ['anthropic', 'responses'] as const)
  test(`${protocol} 复用同一重试与持久记录边界`, async () =>
    fixture(async ({ start, end, store }) => {
      let calls = 0;
      const run = await start(
        async () =>
          ++calls === 1
            ? busy()
            : new Response(protocolStream(protocol), {
                headers: { 'content-type': 'text/event-stream' },
              }),
        { protocol },
      );
      assert.equal((await end).status, 'completed');
      assert.equal(calls, 2);
      assert.equal(
        (await store.listModelAttempts({ sessionId: 'session', runId: run.runId })).length,
        2,
      );
    }));

test('工具完成后重试后续模型请求，读取只执行一次', async () => {
  let reads = 0;
  await fixture(
    async ({ start, end, store, directory }) => {
      await writeFile(join(directory, 'notes.txt'), '文件正文');
      await store.setSessionWorkspace({ sessionId: 'session', workspaceRoot: directory });
      let calls = 0;
      const run = await start(
        async () => {
          calls++;
          const content =
            calls === 1
              ? readProtocolStream('chat-completions', { file_path: 'notes.txt' })
              : calls === 2
                ? null
                : protocolStream('chat-completions', { chunks: ['读取完成'] });
          return content === null
            ? busy()
            : new Response(content, { headers: { 'content-type': 'text/event-stream' } });
        },
        {},
        { workspaceRoot: directory },
      );
      assert.equal((await end).status, 'completed');
      assert.equal(calls, 3);
      assert.equal(reads, 1);
      const attempts = await store.listModelAttempts({ sessionId: 'session', runId: run.runId });
      assert.deepEqual(
        attempts.map((value) => [value.stepOrdinal, value.attempt]),
        [
          [0, 1],
          [1, 1],
          [1, 2],
        ],
      );
      assert.equal((await store.getMessage(run.outputMessageId)).content, '读取完成');
    },
    undefined,
    undefined,
    (store) => ({
      tools: {
        store,
        definitions: [
          createReadTool({
            read: async (...args) => {
              reads++;
              return createFileReader().read(...args);
            },
          }),
        ],
      },
    }),
  );
});

test('遗留等待计划启动时标为中断，不产生新尝试', async () =>
  fixture(async ({ store, directory }) => {
    await store.beginRun({
      sessionId: 'session',
      runId: 'orphan',
      requestKey: 'orphan',
      inputMessageId: 'input-orphan',
      outputMessageId: 'output-orphan',
      content: '输入',
      modelRef: 'test',
    });
    const attempt: ModelAttempt = {
      attemptId: 'orphan-attempt',
      runId: 'orphan',
      sessionId: 'session',
      stepId: 'orphan-step',
      stepOrdinal: 0,
      attempt: 1,
      providerId: 'test',
      providerName: 'test',
      modelId: 'test',
      modelName: 'test',
      protocol: 'chat-completions',
      status: 'requesting',
      startedAt: Date.now(),
      finishedAt: null,
      outputCommitted: false,
      failure: null,
      response: emptyModelResponse(),
      usage: null,
    };
    await store.saveModelAttempt(attempt);
    await store.saveModelAttempt({
      ...attempt,
      status: 'failed',
      finishedAt: Date.now(),
      failure: {
        phase: 'response',
        category: 'server',
        retryable: true,
        providerCode: null,
        message: null,
      },
    });
    await store.saveModelRetryState({
      runId: 'orphan',
      stepId: 'orphan-step',
      attemptId: 'orphan-attempt',
      attempt: 1,
      maxAttempts: 3,
      state: 'waiting',
      category: 'server',
      statusCode: 503,
      stopReason: null,
      nextAttemptAt: Date.now() + 4000,
    });
    // 第二个连接执行与进程重启相同的启动核对，保留首个连接仅用于观测。
    const reopened = await openDatabase({
      databasePath: join(directory, 'test.sqlite'),
      migrationsDirectory: resolve('src/infrastructure/database/migrations'),
    });
    try {
      const state = reopened.store.getModelRetryState('orphan');
      assert.equal(state.state, 'interrupted');
      assert.equal(state.nextAttemptAt, null);
      assert.equal(
        reopened.store.listModelAttempts({ sessionId: 'session', runId: 'orphan' }).length,
        1,
      );
    } finally {
      reopened.close();
    }
  }));

test('等待建议解析及安全详情保留真实错误，省略请求回显和超大正文', () => {
  const capture = createModelFailureCapture(['private-key', '私有工具结果']);
  const response = new Response(null, {
    status: 503,
    headers: {
      'retry-after-ms': '125',
      'retry-after': '9',
      'x-request-id': 'safe-id',
      'set-cookie': 'private-cookie',
    },
  });
  capture.observeResponse(
    'https://user:password@example.test/v1/chat?key=private-key#secret',
    response,
    'POST',
  );
  assert.equal(capture.response.retryAfterMs, 125);
  assert.equal(capture.response.url, 'https://example.test/v1/chat');
  const error = (body: string) =>
    new APICallError({
      message: 'api failed',
      url: 'https://example.test',
      requestBodyValues: {},
      responseBody: body,
      statusCode: 503,
      isRetryable: true,
    });
  capture.inspect(
    error(
      JSON.stringify({
        error: { code: 'service_unavailable_error', message: 'private-key 私有工具结果' },
        request: { messages: ['private-history'], headers: { 'custom-key': 'unknown-key' } },
      }),
    ),
  );
  assert.doesNotMatch(
    JSON.stringify(capture.response),
    /password|private-key|私有工具结果|private-history|unknown-key|private-cookie/,
  );
  assert.match(capture.response.body, /omitted/);
  response.headers.set('retry-after-ms', 'invalid');
  response.headers.set('retry-after', new Date(Date.now() + 10_000).toUTCString());
  capture.observeResponse('https://example.test', response, 'POST');
  assert.ok(capture.response.retryAfterMs > 8000 && capture.response.retryAfterMs <= 10_000);
  const longSecret = 'k'.repeat(70000);
  const huge = createModelFailureCapture([longSecret]);
  huge.inspect(error(longSecret));
  assert.equal(huge.response.body, null);
  assert.equal(huge.response.bodyOmitted, true);
  assert.equal(huge.response.bodyTruncated, true);
  const unicode = createModelFailureCapture([]);
  unicode.inspect(error('😀'.repeat(10000)));
  assert.ok(new TextEncoder().encode(unicode.response.body).byteLength <= 16 * 1024);
  assert.equal(unicode.response.body.isWellFormed(), true);
});

test('网络原因可核实才重试，TLS 与未知异常保持确定性失败', () => {
  for (const [code, category, retryable] of [
    ['ECONNRESET', 'network', true],
    ['UND_ERR_HEADERS_TIMEOUT', 'timeout', true],
    ['CERT_HAS_EXPIRED', 'tls', false],
    ['UNKNOWN_FAILURE', 'unknown', false],
  ]) {
    const capture = createModelFailureCapture([]);
    capture.inspect(
      new TypeError('fetch failed', { cause: Object.assign(new Error('socket failed'), { code }) }),
    );
    assert.equal(capture.failure.category, category);
    assert.equal(capture.failure.retryable, retryable);
    assert.equal(capture.response.statusCode, null);
  }
});
