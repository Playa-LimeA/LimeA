import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setImmediate as tick } from 'node:timers/promises';
import test from 'node:test';
import { getOfferingsOfProvider } from '@limea/model-catalog';
import { createRunController } from '../out/execution/harness/index.js';
import { createChatService } from '../out/execution/application/conversations/chat-service.js';
import { createModelDriver } from '../out/execution/backend/bootstrap/model-driver.js';
import { createModelBinding } from '../out/execution/integrations/models/model-factory.js';
import { streamModelText } from '../out/execution/integrations/models/text-stream.js';
import { applyMessageEvent } from '../out/execution/ui/default/features/chat/message-events.js';
import { openDatabase } from '../out/storage/infrastructure/database/open-database.js';
import { protocolStream, textMessages } from './fixtures/model-protocol-stream.mjs';

const resources = resolve('src/infrastructure/database/migrations');
const defaults = {
  sessionId: 'session',
  requestKey: 'request',
  content: '本次输入',
  modelRef: 'test/model',
  loadHistory: async () => [],
};

async function fixture(action) {
  const directory = await mkdtemp(join(tmpdir(), 'limea-harness-'));
  const databasePath = join(directory, 'limea.sqlite');
  let database;
  let runs;
  try {
    database = await openDatabase({ databasePath, migrationsDirectory: resources });
    database.store.createSession({ sessionId: 'session', title: '测试会话' });
    // 真实 SQLite 事务，接口与数据库线程公开的异步仓储一致。
    const store = Object.fromEntries(
      [
        'createSession',
        'getSession',
        'listSessions',
        'beginRun',
        'getRun',
        'saveOutput',
        'finishRun',
        'listMessages',
        'getMessage',
      ].map((name) => [name, async (input) => database.store[name](input)]),
    );
    const events = [];
    const terminals = [];
    const create = (overrides = {}) => {
      runs = createRunController({
        store,
        emit(event) {
          events.push(event);
          if (event.type !== 'output-delta')
            for (const waiter of terminals.splice(0)) waiter.resolve(event);
        },
        ...overrides,
      });
      return runs;
    };
    await action({
      database,
      databasePath,
      store,
      events,
      create,
      terminal: () => {
        const existing = events.findLast((event) => event.type !== 'output-delta');
        if (existing) return Promise.resolve(existing);
        const pending = Promise.withResolvers();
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

function streaming(onStart = () => {}) {
  const gate = Promise.withResolvers();
  const entered = Promise.withResolvers();
  const model = {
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

async function savedTurn(store, sessionId, index, content, answer, status = 'completed') {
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
    let terminalSnapshot;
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
    assert.equal((await store.getRun(run.runId)).status, 'completed');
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
      (error) => error.detail.code === 'session-busy',
    );
    await assert.rejects(
      runs.start({ ...input, content: '不同输入' }),
      (error) => error.detail.code === 'request-key-conflict',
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
]) {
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
    assert.equal(database.store.getRun(first.runId).errorCode.includes(secret), false);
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
    const model = {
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
    const saved = Promise.withResolvers();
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
    const saved = Promise.withResolvers();
    const release = Promise.withResolvers();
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
    const input = {
      ...defaults,
      model: {
        async *stream() {
          calls++;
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

test('慢存储最多一个在途快照，结束等待它落库并保存最新完整内容', { timeout: 5000 }, async () => {
  await fixture(async ({ create, terminal, store, database }) => {
    const written = Promise.withResolvers();
    const release = Promise.withResolvers();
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
    const input = {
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
      const entered = Promise.withResolvers();
      const release = Promise.withResolvers();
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
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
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
    const ended = Promise.withResolvers();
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
      const contexts = [];
      const runs = create();
      const service = createChatService({
        conversations: store,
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
    const reading = Promise.withResolvers();
    const release = Promise.withResolvers();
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
      },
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
    const rejected = assert.rejects(starting, { code: 'harness-closed' });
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

test('三种协议的内部思考不进入界面事件、持久正文或下一轮历史', { timeout: 10000 }, async () => {
  const record = getOfferingsOfProvider('minimax-cn').find(
    (entry) => entry.apiModelId === 'MiniMax-M3',
  );
  assert.ok(record);
  const privateText = 'private-reasoning-test-only';
  for (const protocol of ['chat-completions', 'anthropic', 'responses']) {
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
            reasoning: privateText,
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
        decoded.some((event) => event.type === 'reasoning-delta' && event.delta === privateText),
        protocol,
      );
      assert.equal(decoded.at(-1).type, 'finish');
      const bodies = [];
      const service = createChatService({
        conversations: store,
        runs: create(),
        createModelDriver: (config, level) =>
          createModelDriver(config, level, {
            async fetch(_url, init) {
              bodies.push(JSON.parse(init.body));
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
          assert.equal(database.store.getMessage(started.run.outputMessageId).content, '公开回答');
        }
        assert.deepEqual(textMessages(bodies[1], protocol), [
          { role: 'user', content: '第一问' },
          { role: 'assistant', content: '公开回答' },
          { role: 'user', content: '第二问' },
        ]);
        const displayed = await service.listMessages({ sessionId: 'session' });
        for (const value of [events, displayed, bodies]) {
          const serialized = JSON.stringify(value);
          assert.ok(!serialized.includes(privateText));
          assert.ok(!serialized.includes('private-signature-test-only'));
          assert.ok(!serialized.includes('private-encrypted-test-only'));
        }
        assert.equal(bodies.length, 2);
      } finally {
        await service.dispose();
      }
    });
  }
});

test('失败和取消的部分回答仍能查看，但不混入下一轮模型历史', { timeout: 5000 }, async () => {
  await fixture(async ({ create, store, events }) => {
    for (const status of ['failed', 'cancelled', 'completed']) {
      await savedTurn(store, 'session', status, `${status}问题`, `${status}回答`, status);
    }
    const captured = [];
    const service = createChatService({
      conversations: store,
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
      assert.deepEqual(captured, [
        [
          { role: 'user', content: 'failed问题' },
          { role: 'user', content: 'cancelled问题' },
          { role: 'user', content: 'completed问题' },
          { role: 'assistant', content: 'completed回答' },
          { role: 'user', content: '继续' },
        ],
      ]);
    } finally {
      await service.dispose();
    }
  });
});

test(
  '历史保留最近 64 条完整消息，256000 字节边界按中文实际字节裁剪',
  { timeout: 5000 },
  async () => {
    await fixture(async ({ create, store, events }) => {
      await store.createSession({ sessionId: 'count', title: '数量上限' });
      for (let index = 0; index < 40; index++) {
        await savedTurn(store, 'count', index, `问${index}`, `答${index}`);
      }
      const expected = Array.from({ length: 32 }, (_, index) => [
        { role: 'user', content: `问${index + 8}` },
        { role: 'assistant', content: `答${index + 8}` },
      ]).flat();
      const contexts = [];
      const service = createChatService({
        conversations: store,
        runs: create(),
        createModelDriver: () => ({
          async *stream({ messages }) {
            contexts.push(messages);
            yield { type: 'finish' };
          },
        }),
      });
      const run = async (sessionId) => {
        const started = await service.startRun(
          {
            sessionId,
            requestKey: 'bounded',
            content: '当前输入',
          },
          { offeringId: 'test/model', apiKey: 'fake' },
        );
        while (
          !events.some(
            (event) => event.type === 'run-finished' && event.runId === started.run.runId,
          )
        )
          await tick();
        return contexts.at(-1);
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
            ...(extra === 0 ? [{ role: 'user', content: input }] : []),
            { role: 'assistant', content: answer },
          ]);
          assert.ok(
            history.reduce(
              (total, message) => total + Buffer.byteLength(message.content, 'utf8'),
              0,
            ) <= 256000,
          );
          const saved = await store.getMessage(`${sessionId}-1-output`);
          assert.equal(saved.content, answer, '裁剪模型历史不能改写已保存的消息');
        }
      } finally {
        await service.dispose();
      }
    });
  },
);

test(
  '真实进程中断后重启保留已提交片段，标为中断且同请求不自动重放',
  { timeout: 15000 },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'limea-harness-'));
    const databasePath = join(directory, 'limea.sqlite');
    let child;
    let database;
    let runs;
    try {
      child = spawn(
        process.execPath,
        ['tests/fixtures/harness-interrupt.mjs', databasePath, resources],
        { stdio: ['ignore', 'ignore', 'pipe', 'ipc'], windowsHide: true },
      );
      let stderr = '';
      child.stderr.on('data', (data) => {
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
      assert.equal(database.store.getRun(saved.runId).status, 'interrupted');
      assert.equal(database.store.getRun(saved.runId).errorCode, 'process-interrupted');
      assert.equal(database.store.getMessage(saved.messageId).content, '崩溃前片段');
      let calls = 0;
      runs = createRunController({
        store: {
          beginRun: async (input) => database.store.beginRun(input),
          saveOutput: async (input) => database.store.saveOutput(input),
          finishRun: async (input) => database.store.finishRun(input),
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

test('界面重放早到的增量不重复快照正文，终态和未确认状态停止流展示', () => {
  const message = {
    messageId: 'output',
    sessionId: 'session',
    runId: 'run',
    content: '你🙂',
    contentLength: 3,
    status: 'partial',
    preview: '你🙂',
    updatedAt: 1,
  };
  let messages = [message];
  for (const [offset, delta] of [
    [0, '你'],
    [1, '🙂好'],
    [3, '好'],
  ])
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
