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
import { createSkillTool } from '../../../out/execution/harness/tools/builtin/skill.js';
import { emptyModelResponse } from '../../../out/execution/shared/contracts/model-attempts.js';
import type { ModelAttempt } from '../../../out/execution/shared/contracts/model-attempts.js';
import { createModelFailureCapture } from '../../../out/execution/integrations/models/model-failure.js';
import { createPrivateModel } from '../../../out/execution/harness/core/private-model.js';
import { createModelDiagnosticLogger } from '../bootstrap/model-diagnostics.ts';

type OpenedDatabase = Awaited<ReturnType<typeof openDatabase>>;
// fixture 仓储把数据库的同步方法包成异步转发，键与签名同数据库仓储一一对应。
type AsyncStore = {
  [K in keyof OpenedDatabase['store']]: (
    ...args: Parameters<OpenedDatabase['store'][K]>
  ) => Promise<Awaited<ReturnType<OpenedDatabase['store'][K]>>>;
};
type ControllerOverrides = Partial<
  Pick<
    Parameters<typeof createRunController>[0],
    'tools' | 'onDiagnostic' | 'readModelPreferences' | 'prepareModelContext'
  >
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

test('side-chat model never invokes memory or plugin preparation', async () => {
  let prepared = 0,
    requested = '';
  const driver = await createModelDriver(
    { ...connection, contextWindow: 32000 },
    undefined,
    {
      fetch: async (_url, init) => {
        requested = String(init?.body);
        return new Response(protocolStream('chat-completions', { chunks: ['侧聊回答'] }), {
          headers: { 'content-type': 'text/event-stream' },
        });
      },
    },
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    'work',
    'side-chat',
  );
  for await (const event of driver.stream({
    messages: [{ role: 'user', content: '只解释主聊' }],
    signal: new AbortController().signal,
    prepareContext: async () => {
      prepared++;
      return {
        instructionSuffix: 'forbidden-memory',
        appendedMessages: [],
        receipt: { snapshotId: 'side', omitted: [], details: {} },
      };
    },
  }))
    assert.notEqual(event.type, 'error');
  assert.equal(prepared, 0);
  assert.ok(requested);
  assert.doesNotMatch(requested, /forbidden-memory/);
});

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

for (const protocol of ['anthropic', 'responses'] as const) {
  for (const reasoningOnly of [false, true])
    test(`${protocol} 无协议终态的${reasoningOnly ? '纯思考' : '正文'}保存失败且重启不重放`, async () =>
      fixture(async ({ start, end, store, directory, events }) => {
        let requests = 0;
        let wire = protocolStream(protocol, {
          chunks: reasoningOnly ? [] : ['保留部分回答'],
          reasoning: reasoningOnly ? '未完成思考' : undefined,
          finish: false,
        });
        if (reasoningOnly) {
          // 截在思考之后、正文开始之前，确保没有正文事件关闭重试入口。
          const boundary =
            protocol === 'anthropic'
              ? wire.indexOf(
                  'event: content_block_start',
                  wire.indexOf('event: content_block_start') + 1,
                )
              : wire.lastIndexOf('event: response.output_item.added');
          assert.ok(boundary > 0);
          wire = wire.slice(0, boundary);
        }
        const run = await start(
          async () => {
            requests++;
            return new Response(wire, { headers: { 'content-type': 'text/event-stream' } });
          },
          { protocol },
        );
        assert.equal((await end).status, 'failed');
        assert.equal(requests, 1);
        const [attempt] = await store.listModelAttempts({ sessionId: 'session', runId: run.runId });
        assert.equal(attempt.status, 'failed');
        assert.equal(attempt.finishReason, 'interrupted');
        assert.equal(attempt.rawFinishReason, null);
        assert.equal(attempt.failure?.phase, 'stream');
        assert.equal(attempt.failure?.category, 'protocol');
        assert.equal(attempt.failure?.retryable, false);
        assert.equal(attempt.failure?.providerCode, null);
        assert.equal(attempt.usage?.totalTokens, null);
        assert.equal(attempt.outputKind, reasoningOnly ? 'reasoning' : 'other');
        assert.equal(
          events.some((e) => e.type === 'attempt-output-recovered'),
          false,
        );
        const message = await store.getMessage(run.outputMessageId);
        assert.ok(
          message.parts.some((p) => p.text === (reasoningOnly ? '未完成思考' : '保留部分回答')),
        );
        const reopened = await openDatabase({
          databasePath: join(directory, 'test.sqlite'),
          migrationsDirectory: resolve('src/infrastructure/database/migrations'),
        });
        try {
          assert.deepEqual(
            reopened.store.listModelAttempts({ sessionId: 'session', runId: run.runId }),
            [attempt],
          );
          assert.equal(reopened.store.getRun(run.runId).status, 'failed');
          assert.equal(requests, 1);
        } finally {
          reopened.close();
        }
      }));

  for (const completedPreviousStep of [false, true])
    test(`${protocol} 工具参数完整后断流不执行本步工具，前步完成=${completedPreviousStep}`, async () => {
      let reads = 0;
      await fixture(
        async ({ start, end, store, directory }) => {
          await writeFile(join(directory, 'notes.txt'), '已保存内容');
          await store.setSessionWorkspace({ sessionId: 'session', workspaceRoot: directory });
          let requests = 0;
          const run = await start(
            async () => {
              requests++;
              return new Response(
                readProtocolStream(
                  protocol,
                  { file_path: 'notes.txt' },
                  {
                    callId: `read-${requests}`,
                    finish: completedPreviousStep && requests === 1,
                  },
                ),
                { headers: { 'content-type': 'text/event-stream' } },
              );
            },
            { protocol },
            { workspaceRoot: directory },
          );
          assert.equal((await end).status, 'failed');
          assert.equal(requests, completedPreviousStep ? 2 : 1);
          assert.equal(reads, completedPreviousStep ? 1 : 0);
          const message = await store.getMessage(run.outputMessageId);
          const tools = message.parts.flatMap((p) => (p.tool ? [p.tool] : []));
          assert.equal(tools.length, requests);
          assert.equal(tools.at(-1).status, 'cancelled');
          const attempts = await store.listModelAttempts({
            sessionId: 'session',
            runId: run.runId,
          });
          assert.equal(attempts.at(-1).finishReason, 'interrupted');
          assert.equal(attempts.at(-1).status, 'failed');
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

  for (const toolResult of [false, true])
    test(`${protocol} 无请求生命周期的私有调用拒绝中断的${toolResult ? '工具结果' : '结构化正文'}`, async () => {
      let requests = 0;
      const driver = await createModelDriver({ ...connection, protocol }, undefined, {
        fetch: async () => {
          requests++;
          const wire = toolResult
            ? readProtocolStream(
                protocol,
                { word: '苹果' },
                { name: 'plugin_0000000000000000_respond', finish: false },
              )
            : protocolStream(protocol, { chunks: ['{"word":"苹果"}'], finish: false });
          return new Response(wire, { headers: { 'content-type': 'text/event-stream' } });
        },
      });
      await assert.rejects(
        createPrivateModel(driver, new AbortController().signal).request({
          inheritCharacter: false,
          prompt: '返回词语',
          outputSchema: {
            type: 'object',
            properties: { word: { type: 'string' } },
            required: ['word'],
          },
        }),
        /private-model-request-failed/,
      );
      assert.equal(requests, 1, '协议中断不能触发结构化结果纠正请求');
    });
}

test('未知供应商结束原因保留已知用量与原始原因，不按成功保存', async () =>
  fixture(async ({ start, end, store, directory }) => {
    const run = await start(
      async () =>
        new Response(
          protocolStream('chat-completions', { chunks: ['部分内容'] }).replace(
            '"finish_reason":"stop"',
            '"finish_reason":"future-reason"',
          ),
          { headers: { 'content-type': 'text/event-stream' } },
        ),
    );
    assert.equal((await end).status, 'failed');
    const [attempt] = await store.listModelAttempts({ sessionId: 'session', runId: run.runId });
    assert.equal(attempt.finishReason, 'other');
    assert.equal(attempt.rawFinishReason, 'future-reason');
    assert.equal(attempt.usage?.outputTokens, 3);
    assert.equal(attempt.failure?.retryable, false);
    const reopened = await openDatabase({
      databasePath: join(directory, 'test.sqlite'),
      migrationsDirectory: resolve('src/infrastructure/database/migrations'),
    });
    try {
      assert.deepEqual(
        reopened.store.listModelAttempts({ sessionId: 'session', runId: run.runId }),
        [attempt],
      );
    } finally {
      reopened.close();
    }
  }));

for (const lostAck of [false, true])
  test(`中断失败记录${lostAck ? '确认丢失' : '保存失败'}后不发新请求或宣称成功`, async () =>
    fixture(
      async ({ start, end, events }) => {
        let requests = 0;
        await start(
          async () => {
            requests++;
            return new Response(
              protocolStream('responses', { chunks: ['保留内容'], finish: false }),
              { headers: { 'content-type': 'text/event-stream' } },
            );
          },
          { protocol: 'responses' },
        );
        const terminal = await end;
        assert.equal(terminal.status, 'failed');
        assert.equal(terminal.errorCode, 'conversation-storage-failed');
        assert.equal(requests, 1);
        assert.equal(
          events.some((e) => e.type === 'run-finished' && e.status === 'completed'),
          false,
        );
      },
      undefined,
      (store) => ({
        ...store,
        saveModelAttempt: async (value) => {
          if (value.status === 'failed' && value.finishReason === 'interrupted') {
            if (lostAck) await store.saveModelAttempt(value);
            throw new Error('attempt acknowledgement unavailable');
          }
          return store.saveModelAttempt(value);
        },
      }),
    ));

test('memory context is finalized once with full instructions and reused byte-for-byte on automatic retries', async () => {
  let prepared = 0;
  const bodies: string[] = [];
  await fixture(
    async ({ start, end }) => {
      await start(
        async (_url, init) => {
          bodies.push(String(init?.body));
          return bodies.length === 1
            ? busy()
            : new Response(protocolStream('chat-completions', { chunks: ['完成'] }), {
                headers: { 'content-type': 'text/event-stream' },
              });
        },
        { contextWindow: 32000 },
      );
      assert.equal((await end).status, 'completed');
      assert.equal(prepared, 1);
      assert.equal(bodies.length, 2);
      assert.equal(bodies[0], bodies[1]);
      assert.match(bodies[0]!, /frozen-memory/);
      assert.match(bodies[0]!, /external-reference/);
      // 外部参考并入当前问题的开头，不单独追加为末尾的用户消息。
      const sent = (JSON.parse(bodies[0]!) as { messages: { role: string; content: unknown }[] })
        .messages;
      const last = sent.at(-1)!;
      assert.equal(last.role, 'user');
      assert.match(
        JSON.stringify(last.content),
        /^\[\{"type":"text","text":"external-reference"\},/,
      );
      assert.equal(
        sent.filter((message) => JSON.stringify(message.content).includes('external-reference'))
          .length,
        1,
      );
    },
    undefined,
    undefined,
    () => ({
      prepareModelContext: () => async (input) => {
        prepared++;
        assert.ok(input.instructions.length > 0);
        assert.ok(input.messages.length > 0);
        assert.ok(input.outputReserve > 0);
        return {
          instructionSuffix: '\nfrozen-memory',
          appendedMessages: [{ role: 'user', content: 'external-reference' }],
          receipt: { snapshotId: 'fixed', omitted: [], details: {} },
        };
      },
    }),
  );
});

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

for (const [providerId, root] of [
  ['opencode', 'https://opencode.ai/inference/openai/v1/'],
  ['opencode-go', 'https://opencode.ai/inference/go/openai/v1/'],
] as const) {
  test(`${providerId} 跨轮与重试复用会话路由标识，不随驱动重建改变`, async () => {
    const sessions: string[] = [];
    for (let round = 0; round < 2; round++) {
      await fixture(async ({ start, end }) => {
        await start(
          async (url, init) => {
            assert.equal(String(url), `${root}chat/completions`);
            const headers = new Headers(init?.headers);
            const session = headers.get('x-opencode-session');
            assert.ok(session && /^ses_[0-9a-f]{32}$/.test(session));
            assert.equal(headers.get('user-agent'), 'LimeA');
            sessions.push(session);
            if (sessions.length === 1) return busy();
            return new Response(protocolStream('chat-completions', { chunks: ['恢复完成'] }), {
              headers: { 'content-type': 'text/event-stream' },
            });
          },
          {
            offeringId: `${providerId}/deepseek-v4.1-flash`,
            baseURL: root,
          },
        );
        assert.equal((await end).status, 'completed');
      });
    }
    assert.equal(sessions.length, 3);
    assert.equal(new Set(sessions).size, 1);
  });
}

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

test('重试发送前复核技能版本，失效后不发出第二次模型请求', async () => {
  let checks = 0;
  let activations = 0;
  let fetches = 0;
  let materializations = 0;
  await fixture(
    async ({ start, end, store, directory }) => {
      const run = await start(
        async (_url, init) => {
          fetches++;
          assert.match(String(init?.body), /fixed skill instructions/);
          return busy();
        },
        { contextWindow: 32_000 },
        { humanInput: true, workspaceRoot: directory },
      );
      const terminal = await end;
      assert.equal(terminal.status, 'failed');
      assert.equal(fetches, 1);
      assert.equal(checks, 2);
      assert.equal(activations, 1);
      assert.equal(materializations, 1);
      const attempts = await store.listModelAttempts({ sessionId: 'session', runId: run.runId });
      assert.equal(attempts.length, 2);
      assert.equal(attempts[1].failure?.retryable, false);
      assert.equal((await store.getRun(run.runId))?.errorCode, 'skill-preload-invalidated');
    },
    undefined,
    undefined,
    (store) => ({
      tools: {
        store,
        definitions: [createSkillTool({ load: async () => assert.fail('未请求工具') })],
        async prepareSkillContext() {
          return {
            notices: [],
            candidates: [
              {
                name: 'pinned',
                preview: { role: 'user', content: 'fixed skill instructions' },
                async materialize() {
                  materializations++;
                  return {
                    message: { role: 'user', content: 'fixed skill instructions' },
                    async revalidate() {
                      if (++checks > 1) throw new Error('skill-stale');
                    },
                    activate() {
                      activations++;
                    },
                  };
                },
              },
            ],
          };
        },
      },
    }),
  );
});

test('项目约定参与重试时隔离供应商响应片段和调试日志', async () => {
  const lines: string[] = [];
  const rules = 'PROJECT-RULE-INPUT\nproject-echo-body project-echo-status project-echo-id';
  await fixture(
    async ({ start, end, store, directory }) => {
      const requests: string[] = [];
      const run = await start(
        async (_url, request) => {
          requests.push(String(request?.body));
          return requests.length === 1
            ? new Response(
                JSON.stringify({
                  error: { code: 'server_error', message: 'Echo: project-echo-body' },
                }),
                {
                  status: 503,
                  statusText: 'project-echo-status',
                  headers: {
                    'content-type': 'application/json',
                    'x-request-id': 'project-echo-id',
                  },
                },
              )
            : new Response(protocolStream('chat-completions', { chunks: ['恢复完成'] }), {
                headers: { 'content-type': 'text/event-stream' },
              });
        },
        { contextWindow: 64_000 },
        { workspaceRoot: directory, getProjectInstructions: () => Promise.resolve(rules) },
      );
      assert.equal((await end).status, 'completed');
      assert.equal(requests.length, 2);
      assert.equal(requests[0], requests[1]);
      assert.match(requests[0]!, /PROJECT-RULE-INPUT/);
      assert.equal((await store.getMessage(run.outputMessageId)).content, '恢复完成');

      const reopened = await openDatabase({
        databasePath: join(directory, 'test.sqlite'),
        migrationsDirectory: resolve('src/infrastructure/database/migrations'),
      });
      try {
        const attempts = reopened.store.listModelAttempts({
          sessionId: 'session',
          runId: run.runId,
        });
        assert.deepEqual(
          attempts.map(({ status }) => status),
          ['failed', 'succeeded'],
        );
        const failed = reopened.store.getModelAttempt({
          sessionId: 'session',
          attemptId: attempts[0]!.attemptId,
        });
        assert.ok(failed);
        assert.equal(failed.failure?.category, 'server');
        assert.equal(failed.failure?.retryable, true);
        assert.equal(failed.failure?.providerCode, null);
        assert.equal(failed.failure?.message, null);
        assert.equal(failed.response.statusCode, 503);
        assert.equal(failed.response.body, null);
        assert.equal(failed.response.bodyOmitted, true);
        assert.equal(failed.response.requestId, null);
        assert.equal(attempts[1]!.finishReason, 'stop');
        assert.equal(attempts[1]!.rawFinishReason ?? null, null);
        assert.doesNotMatch(
          JSON.stringify({ failed, attempts }),
          /project-echo|PROJECT-RULE-INPUT/,
        );
        assert.doesNotMatch(
          lines.join('\n'),
          /project-echo|PROJECT-RULE-INPUT|http\.body|sdk\.error/,
        );
        assert.ok(
          lines.some((line) => line.includes('reasoning.selection')),
          '调试已启用',
        );
      } finally {
        reopened.close();
      }
    },
    { baseDelayMs: 1, timeoutMs: 2000 },
    undefined,
    () => ({
      onDiagnostic: createModelDiagnosticLogger([], {}, (line) => lines.push(line), 'verbose'),
    }),
  );
});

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

test('已有正文后断流，保留内容且禁止重试', async () =>
  fixture(async ({ start, end, store }) => {
    let calls = 0;
    const prefix = protocolStream('chat-completions', {
      chunks: ['已生成'],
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
        (part) => part.kind === 'text' && part.text === '已生成',
      ),
    );
  }));

function reasoningFailure(protocol = 'chat-completions', ended = false, textStarted = false) {
  const prefix = protocolStream(protocol, { chunks: [], reasoning: '先分析', finish: false });
  if (protocol === 'anthropic') {
    const boundary = textStarted
      ? prefix.length
      : ended
        ? prefix.indexOf(
            'event: content_block_start',
            prefix.indexOf('event: content_block_start') + 1,
          )
        : prefix.indexOf('event: content_block_stop');
    return (
      prefix.slice(0, boundary) +
      'event: error\ndata: {"type":"error","error":{"type":"overloaded_error","message":"busy"}}\n\n'
    );
  }
  return prefix + 'data: {"error":{"type":"overloaded_error","message":"busy"}}\n\n';
}

for (const protocol of ['chat-completions', 'anthropic'] as const)
  for (const ended of protocol === 'anthropic' ? [false, true] : [false])
    test(`${protocol} 思考${ended ? '已结束' : '未结束'}后断流，只重试本步并隔离旧思考`, async () =>
      fixture(async ({ start, end, store, events, directory }) => {
        let calls = 0;
        const bodies: string[] = [];
        const run = await start(
          async (_input, init) => {
            bodies.push(String(init?.body));
            return new Response(
              ++calls === 1
                ? reasoningFailure(protocol, ended)
                : protocolStream(protocol, { chunks: ['完成'], reasoning: '重新分析' }),
              {
                headers: { 'content-type': 'text/event-stream' },
              },
            );
          },
          { protocol },
        );
        assert.equal((await end).status, 'completed');
        assert.equal(calls, 2);
        assert.equal(bodies[0], bodies[1]);
        const attempts = await store.listModelAttempts({ sessionId: 'session', runId: run.runId });
        assert.deepEqual(
          attempts.map((a) => [a.stepOrdinal, a.attempt, a.status]),
          [
            [0, 1, 'failed'],
            [0, 2, 'succeeded'],
          ],
        );
        assert.equal(attempts[0]!.outputKind, 'reasoning');
        const message = (await store.getMessage(run.outputMessageId))!;
        assert.equal(message.status, 'complete');
        assert.equal(message.content, '完成');
        const reasoning = message.parts.filter((p) => p.kind === 'reasoning');
        assert.deepEqual(
          reasoning.map((p) => p.text),
          ['先分析', '重新分析'],
        );
        assert.equal(reasoning[0]!.state, ended ? 'complete' : 'failed');
        assert.equal(reasoning[0]!.recoveryExcluded, true);
        assert.equal(reasoning[1]!.recoveryExcluded, undefined);
        assert.equal(reasoning[0]!.attemptId, attempts[0]!.attemptId);
        assert.equal(reasoning[1]!.attemptId, attempts[1]!.attemptId);
        assert.equal(
          events.filter((e) => e.type === 'part-ended' && e.part.partId === reasoning[0]!.partId)
            .length,
          1,
        );
        assert.equal(events.filter((e) => e.type === 'attempt-output-recovered').length, 1);
        const reopened = await openDatabase({
          databasePath: join(directory, 'test.sqlite'),
          migrationsDirectory: resolve('src/infrastructure/database/migrations'),
        });
        try {
          assert.deepEqual(reopened.store.getMessage(run.outputMessageId)!.parts, message.parts);
        } finally {
          reopened.close();
        }
      }));

test('空正文开始事件也禁止思考恢复', async () =>
  fixture(async ({ start, end, store }) => {
    let calls = 0;
    const run = await start(
      async () => {
        calls++;
        return new Response(reasoningFailure('anthropic', true, true), {
          headers: { 'content-type': 'text/event-stream' },
        });
      },
      { protocol: 'anthropic' },
    );
    assert.equal((await end).status, 'failed');
    assert.equal(calls, 1);
    assert.equal(
      (await store.listModelAttempts({ sessionId: 'session', runId: run.runId }))[0]!.outputKind,
      'other',
    );
    assert.ok(
      (await store.getMessage(run.outputMessageId))!.parts.every((p) => !p.recoveryExcluded),
    );
  }));

test('原生托管工具开放时，即使只收到思考也不重试', async () =>
  fixture(async ({ start, end, store }) => {
    let calls = 0;
    const run = await start(
      async () => {
        calls++;
        return new Response(reasoningFailure('anthropic', true), {
          headers: { 'content-type': 'text/event-stream' },
        });
      },
      { protocol: 'anthropic', nativeWebSearch: true },
    );
    assert.equal((await end).status, 'failed');
    assert.equal(calls, 1);
    assert.equal(
      (await store.listModelAttempts({ sessionId: 'session', runId: run.runId }))[0]!
        .reasoningRecoveryAllowed,
      false,
    );
  }));

for (const lostAck of [false, true])
  test(`思考恢复${lostAck ? '提交后确认丢失' : '事务失败'}不发第二个请求`, async () =>
    fixture(
      async ({ start, end, store, events }) => {
        let calls = 0;
        const run = await start(async () => {
          calls++;
          return new Response(reasoningFailure(), {
            headers: { 'content-type': 'text/event-stream' },
          });
        });
        await end;
        assert.equal(calls, 1);
        assert.equal(events.filter((e) => e.type === 'attempt-output-recovered').length, 0);
        assert.equal(
          events.filter((e) => e.type === 'model-request-updated' && e.state.state === 'waiting')
            .length,
          0,
        );
        const parts = (await store.getMessage(run.outputMessageId))!.parts;
        assert.equal(parts[0]!.text, '先分析');
        assert.equal(Boolean(parts[0]!.recoveryExcluded), lostAck);
      },
      undefined,
      (store) => ({
        ...store,
        recoverModelAttempt: async (value) => {
          if (lostAck) await store.recoverModelAttempt(value);
          throw new Error('recovery acknowledgement unavailable');
        },
      }),
    ));

test('思考恢复事务尚未确认时取消，保存事实但不发新请求', async () => {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await fixture(
    async ({ start, end, store, runs }) => {
      let calls = 0;
      const run = await start(async () => {
        calls++;
        return new Response(reasoningFailure(), {
          headers: { 'content-type': 'text/event-stream' },
        });
      });
      await entered.promise;
      runs.cancel(run.runId);
      release.resolve();
      assert.equal((await end).status, 'cancelled');
      assert.equal(calls, 1);
      assert.equal((await store.getMessage(run.outputMessageId))!.parts[0]!.recoveryExcluded, true);
    },
    undefined,
    (store) => ({
      ...store,
      recoverModelAttempt: async (value) => {
        entered.resolve();
        await release.promise;
        return store.recoverModelAttempt(value);
      },
    }),
  );
});

test('恢复等待在途快照完成，旧快照不会覆盖恢复标记', async () => {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const failStream = Promise.withResolvers<void>();
  let saving = false;
  await fixture(
    async ({ start, end, store }) => {
      let calls = 0;
      const run = await start(async () => {
        calls++;
        if (calls > 1) {
          assert.equal(saving, false);
          return new Response(protocolStream('chat-completions'), {
            headers: { 'content-type': 'text/event-stream' },
          });
        }
        return new Response(
          new ReadableStream({
            async start(controller) {
              controller.enqueue(
                new TextEncoder().encode(
                  protocolStream('chat-completions', {
                    chunks: [],
                    reasoning: '先分析',
                    finish: false,
                  }),
                ),
              );
              await failStream.promise;
              controller.enqueue(
                new TextEncoder().encode(
                  'data: {"error":{"type":"overloaded_error","message":"busy"}}\n\n',
                ),
              );
              controller.close();
            },
          }),
          { headers: { 'content-type': 'text/event-stream' } },
        );
      });
      await entered.promise;
      failStream.resolve();
      await new Promise((resolve) => setTimeout(resolve, 30));
      assert.equal(calls, 1);
      release.resolve();
      assert.equal((await end).status, 'completed');
      assert.equal(calls, 2);
      assert.equal((await store.getMessage(run.outputMessageId))!.parts[0]!.recoveryExcluded, true);
    },
    undefined,
    undefined,
    (store) => {
      const saveOutput = store.saveOutput;
      store.saveOutput = async (input) => {
        saving = true;
        entered.resolve();
        await release.promise;
        try {
          return await saveOutput(input);
        } finally {
          saving = false;
        }
      };
      return {};
    },
  );
});

test('思考后开始工具参数，即使未执行工具也禁止恢复', async () =>
  fixture(
    async ({ start, end, store, directory }) => {
      await store.setSessionWorkspace({ sessionId: 'session', workspaceRoot: directory });
      let calls = 0;
      const tool = readProtocolStream('anthropic', { file_path: 'notes.txt' }, { reasoning: true });
      const stop = tool.lastIndexOf('event: content_block_stop');
      const run = await start(
        async () => {
          calls++;
          return new Response(
            tool.slice(0, stop) +
              'event: error\ndata: {"type":"error","error":{"type":"overloaded_error","message":"busy"}}\n\n',
            { headers: { 'content-type': 'text/event-stream' } },
          );
        },
        { protocol: 'anthropic' },
        { workspaceRoot: directory },
      );
      assert.equal((await end).status, 'failed');
      assert.equal(calls, 1);
      const parts = (await store.getMessage(run.outputMessageId))!.parts;
      assert.ok(parts.some((p) => p.kind === 'tool'));
      assert.ok(parts.every((p) => !p.recoveryExcluded));
    },
    undefined,
    undefined,
    (store) => ({ tools: { store, definitions: [createReadTool(createFileReader())] } }),
  ));

test('重试保留的思考继续占用消息字节预算', async () =>
  fixture(async ({ start, end, store }) => {
    let calls = 0;
    const run = await start(async () => {
      calls++;
      return new Response(reasoningFailure().replace('先分析', 'x'.repeat(700_000)), {
        headers: { 'content-type': 'text/event-stream' },
      });
    });
    assert.equal((await end).status, 'failed');
    assert.equal(calls, 2);
    const message = (await store.getMessage(run.outputMessageId))!;
    assert.equal(
      message.parts.reduce((size, p) => size + Buffer.byteLength(p.text), 0),
      1_048_576,
    );
    assert.equal(message.parts[0]!.recoveryExcluded, true);
    assert.equal(message.parts[1]!.state, 'truncated');
    assert.equal((await store.getRun(run.runId))!.errorCode, 'model-output-too-large');
  }));

test('多次恢复不能绕过消息分块上限或重试次数', async () =>
  fixture(
    async ({ start, end, store }) => {
      const source = reasoningFailure('anthropic', true);
      const first = source.indexOf('event: content_block_start');
      const last = source.indexOf('event: error');
      const blocks = Array.from({ length: 128 }, (_, index) =>
        source.slice(first, last).replaceAll('"index":0', `"index":${index}`),
      ).join('');
      let calls = 0;
      const run = await start(
        async () => {
          calls++;
          return new Response(source.slice(0, first) + blocks + source.slice(last), {
            headers: { 'content-type': 'text/event-stream' },
          });
        },
        { protocol: 'anthropic' },
      );
      assert.equal((await end).status, 'failed');
      assert.equal(calls, 3);
      assert.equal((await store.getMessage(run.outputMessageId))!.parts.length, 256);
    },
    { baseDelayMs: 1, timeoutMs: 10_000 },
  ));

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
                ? reasoningFailure()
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
