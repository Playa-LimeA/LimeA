import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { createConversationStream } from '../../../out/execution/application/conversations/conversation-stream.js';
import { createRunController } from '../../../out/execution/harness/index.js';
import { createModelDriver } from '../../../out/execution/backend/bootstrap/model-driver.js';
import { getOfferingsOfProvider } from '@limea/model-catalog';
import { openDatabase } from '../../../out/storage/infrastructure/database/open-database.js';
import type {
  ChatMessagePart,
  ChatRun,
  ChatStreamFrame,
} from '../../../out/execution/shared/contracts/chat.js';
import type { ConversationStream } from '../../../out/execution/application/conversations/conversation-stream.js';
import type { ConversationStore } from '../../../out/execution/application/ports/conversation-store.js';
import type { RunEvent } from '../../../out/execution/harness/index.js';
import type { ModelEvent } from '../../../out/execution/harness/ports/model-driver.js';

const resources = resolve('src/infrastructure/database/migrations');
const runInput = (index = 1) => ({
  sessionId: 'session',
  runId: `run-${index}`,
  requestKey: `request-${index}`,
  inputMessageId: `user-${index}`,
  outputMessageId: `assistant-${index}`,
  content: `用户输入 ${index}`,
  modelRef: 'test/model',
});
const identity = (run: ChatRun) => ({
  sessionId: run.sessionId,
  runId: run.runId,
  messageId: run.outputMessageId,
});
const part = (
  partId: string,
  kind: ChatMessagePart['kind'] = 'reasoning',
  text = '',
  state: ChatMessagePart['state'] = 'streaming',
): ChatMessagePart => ({
  partId,
  kind,
  ordinal: 0,
  text,
  state,
  startedAt: 10,
  endedAt: state === 'streaming' ? null : 20,
});

type OpenedDatabase = Awaited<ReturnType<typeof openDatabase>>;
// fixture 仓储把同步方法包成异步转发，键与签名同 ConversationStore 一一对应。
type AsyncStore = {
  [K in keyof ConversationStore]: (
    ...args: Parameters<ConversationStore[K]>
  ) => Promise<Awaited<ReturnType<ConversationStore[K]>>>;
};
type FixtureContext = {
  database: OpenedDatabase;
  store: AsyncStore;
  stream: ConversationStream;
  frames: ChatStreamFrame[];
  onFrame: (callback: (frame: ChatStreamFrame) => void) => void;
};

async function fixture(action: (context: FixtureContext) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), 'limea-conversation-stream-'));
  const database = await openDatabase({
    databasePath: join(directory, 'limea.sqlite'),
    migrationsDirectory: resources,
  });
  const entries = Object.entries(database.store).filter(
    ([name]) => name !== 'interruptRuns',
  ) as unknown as [string, (...args: unknown[]) => unknown][];
  const store = Object.fromEntries(
    entries.map(([key, value]) => [key, async (...args: unknown[]) => value(...args)]),
  ) as unknown as AsyncStore;
  database.store.createSession({ sessionId: 'session', title: '流式会话测试' });
  const frames: ChatStreamFrame[] = [];
  let onFrame: (frame: ChatStreamFrame) => void = () => {};
  const stream = createConversationStream({
    store,
    emit(frame) {
      frames.push(frame);
      onFrame(frame);
    },
  });
  try {
    await action({
      database,
      store,
      stream,
      frames,
      onFrame: (callback) => {
        onFrame = callback;
      },
    });
  } finally {
    stream.dispose();
    database.close();
    assert.ok(resolve(directory).startsWith(resolve(join(tmpdir(), 'limea-conversation-stream-'))));
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

function start(stream: ConversationStream, run: ChatRun, value: ChatMessagePart) {
  stream.apply({ ...identity(run), type: 'part-started', part: value });
}

test('整理进度独立投影，重开使用较新持久终态且不跨会话传播', async () => {
  await fixture(async ({ database, stream, frames }) => {
    const run = database.store.beginRun(runInput());
    database.store.createSession({ sessionId: 'other', title: '另一个会话' });
    await stream.open({ sessionId: 'session', subscriptionId: 'viewer' });
    await stream.open({ sessionId: 'other', subscriptionId: 'other-viewer' });
    const progress = database.store.beginContextCompactionProgress({
      runId: run.runId,
      operationId: 'operation',
    });
    stream.apply({ ...identity(run), type: 'context-compaction-updated', state: progress });
    const live = await stream.open({ sessionId: 'session', subscriptionId: 'reopened' });
    assert.deepEqual(live.messages.items.at(-1)!.contextCompaction, progress);
    assert.equal(live.messages.items.at(-1)!.content, '');
    assert.ok(frames.some((frame) => frame.contextCompaction?.operationId === 'operation'));
    assert.ok(frames.every((frame) => frame.sessionId === 'session'));
    const count = frames.length;
    stream.apply({ ...identity(run), type: 'context-compaction-updated', state: progress });
    await stream.open({ sessionId: 'session', subscriptionId: 'duplicate' });
    assert.equal(frames.length, count, 'duplicate metadata must not advance stream sequence');
    assert.throws(
      () =>
        stream.apply({
          ...identity(run),
          type: 'context-compaction-updated',
          state: { ...progress, sessionId: 'other' },
        }),
      /invalid-compaction-projection/,
    );
    database.store.finishRun({ runId: run.runId, revision: 1, status: 'cancelled', content: '' });
    stream.apply({ ...identity(run), type: 'run-finished', status: 'cancelled', parts: [] });
    const saved = database.store.getMessage(run.outputMessageId)!.contextCompaction!;
    assert.equal(saved.status, 'cancelled');
    const reopened = await stream.open({ sessionId: 'session', subscriptionId: 'terminal' });
    assert.deepEqual(reopened.messages.items.at(-1)!.contextCompaction, saved);
    assert.equal(reopened.activeRun, null);
    assert.ok(saved.revision > progress.revision);
  });
});

function delta(stream: ConversationStream, run: ChatRun, value: ChatMessagePart, text: string) {
  stream.apply({
    ...identity(run),
    type: 'part-delta',
    partId: value.partId,
    offset: value.text.length,
    delta: text,
  });
  value.text += text;
}

function finish(
  database: OpenedDatabase,
  stream: ConversationStream,
  run: ChatRun,
  value: ChatMessagePart,
) {
  value.state = 'complete';
  value.endedAt = 20;
  database.store.finishRun({ runId: run.runId, revision: 2, parts: [value], status: 'completed' });
  stream.apply({ ...identity(run), type: 'part-ended', part: value });
  stream.apply({ ...identity(run), type: 'run-finished', parts: [value], status: 'completed' });
}

test('恢复独立发布元数据，不再发送已结束思考的结束事件', async () => {
  await fixture(async ({ database, stream, frames }) => {
    const run = database.store.beginRun(runInput());
    const value = { ...part('reasoning-1'), attemptId: 'attempt-1' };
    start(stream, run, value);
    await stream.open({ sessionId: 'session', subscriptionId: 'viewer' });
    delta(stream, run, value, '保留思考');
    value.state = 'complete';
    value.endedAt = 20;
    stream.apply({ ...identity(run), type: 'part-ended', part: value });
    stream.apply({
      ...identity(run),
      type: 'attempt-output-recovered',
      parts: [{ ...value, recoveryExcluded: true }],
    });
    const snapshot = await stream.open({ sessionId: 'session', subscriptionId: 'reopened' });
    const output = snapshot.messages.items.at(-1)!;
    assert.equal(output.parts[0]!.recoveryExcluded, true);
    assert.equal(output.parts[0]!.text, '保留思考');
    assert.equal(output.parts[0]!.state, 'complete');
    assert.equal(
      frames
        .filter((f) => f.subscriptionId === 'viewer')
        .flatMap((f) => f.chunks)
        .filter((c) => c.type === 'reasoning-end').length,
      1,
    );
  });
});

test('订阅建立前快速失败时从持久运行恢复错误，后续成功不会继承旧提示', async () => {
  await fixture(async ({ database, stream }) => {
    const first = database.store.beginRun(runInput());
    database.store.finishRun({
      runId: first.runId,
      revision: 1,
      content: '',
      status: 'failed',
      errorCode: 'context-compaction-limit',
    });
    stream.apply({
      ...identity(first),
      type: 'run-finished',
      status: 'failed',
      errorCode: 'context-compaction-limit',
      parts: [],
    });
    const failed = await stream.open({ sessionId: 'session', subscriptionId: 'after-failure' });
    assert.equal(failed.errorCode, 'context-compaction-limit');
    assert.equal(failed.activeRun, null);
    stream.close('after-failure');

    const next = database.store.beginRun(runInput(2));
    database.store.finishRun({
      runId: next.runId,
      revision: 1,
      content: '完成',
      status: 'completed',
    });
    stream.apply({ ...identity(next), type: 'run-finished', status: 'completed', parts: [] });
    const completed = await stream.open({ sessionId: 'session', subscriptionId: 'after-success' });
    assert.equal(completed.errorCode, undefined);
  });
});

test(
  '异步打开期间数据库快照落后于实时尾部，返回内容与实际水位一致',
  { timeout: 5_000 },
  async () => {
    await fixture(async ({ database, store, stream, frames }) => {
      const run = database.store.beginRun(runInput());
      const value = part('reasoning-1');
      start(stream, run, value);
      delta(stream, run, value, '已保存');
      database.store.saveOutput({ runId: run.runId, revision: 1, parts: [value] });
      delta(stream, run, value, '实时尾部');
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const readMessage = store.getMessage;
      let gated = false;
      store.getMessage = async (messageId) => {
        const message = await readMessage(messageId);
        if (messageId === run.outputMessageId && !gated) {
          gated = true;
          entered.resolve();
          await release.promise;
        }
        return message;
      };
      const opening = stream.open({ sessionId: 'session', subscriptionId: 'viewer' });
      await entered.promise;
      delta(stream, run, value, '等待期间');
      release.resolve();
      const snapshot = await opening;
      const output = snapshot.messages.items.find(
        (message) => message.messageId === run.outputMessageId,
      );
      assert.equal(output!.parts[0].text, '已保存实时尾部等待期间');
      assert.equal(output!.content, '');
      assert.equal(snapshot.sequence, 4);
      assert.equal(snapshot.activeRun!.runId, run.runId);
      assert.equal(database.store.getMessage(run.outputMessageId)!.parts[0].text, '已保存');
      assert.ok(
        frames
          .filter((frame) => frame.subscriptionId === 'viewer')
          .every((frame) => frame.toSequence <= snapshot.sequence),
      );
      delta(stream, run, value, '快照之后');
      finish(database, stream, run, value);
      const future = frames.filter(
        (frame) => frame.subscriptionId === 'viewer' && frame.toSequence > snapshot.sequence,
      );
      assert.equal(future[0]!.fromSequence, snapshot.sequence);
      assert.equal(
        future
          .flatMap((frame) => frame.chunks)
          .filter((chunk) => chunk.type === 'reasoning-delta')
          .map((chunk) => chunk.delta)
          .join(''),
        '快照之后',
      );
    });
  },
);

test('捕获快照前排空待发布批次，后续批次不能跨越快照水位', { timeout: 5_000 }, async () => {
  await fixture(async ({ database, stream, frames }) => {
    const run = database.store.beginRun(runInput());
    const value = part('text-1', 'text');
    start(stream, run, value);
    const first = await stream.open({ sessionId: 'session', subscriptionId: 'first' });
    delta(stream, run, value, '快照前');
    const second = await stream.open({ sessionId: 'session', subscriptionId: 'second' });
    assert.equal(second.sequence, first.sequence + 1);
    assert.equal(second.messages.items.at(-1)!.content, '快照前');
    const boundary = frames.filter((frame) => frame.subscriptionId === 'second');
    assert.ok(boundary.length > 0, '捕获前应已排空旧批次');
    assert.equal(boundary.at(-1)!.toSequence, second.sequence);
    delta(stream, run, value, '快照后');
    finish(database, stream, run, value);
    const delivered = frames.filter((frame) => frame.subscriptionId === 'second');
    assert.ok(
      delivered.every(
        (frame) => frame.toSequence <= second.sequence || frame.fromSequence >= second.sequence,
      ),
    );
    const future = delivered.filter((frame) => frame.toSequence > second.sequence);
    assert.equal(future[0]!.fromSequence, second.sequence);
    assert.equal(
      future
        .flatMap((frame) => frame.chunks)
        .filter((chunk) => chunk.type === 'text-delta')
        .map((chunk) => chunk.delta)
        .join(''),
      '快照后',
    );
  });
});

test('关闭展示订阅不取消真实运行，重开恢复实时推理后仍能完成', { timeout: 5_000 }, async () => {
  await fixture(async ({ database, store, stream, frames }) => {
    const ready = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const terminal = Promise.withResolvers<RunEvent>();
    let signal: AbortSignal | undefined;
    const runs = createRunController({
      store,
      emit(event) {
        stream.apply(event);
        if (event.type === 'part-delta') ready.resolve();
        if (event.type === 'run-finished' || event.type === 'run-unconfirmed')
          terminal.resolve(event);
      },
    });
    try {
      await stream.open({ sessionId: 'session', subscriptionId: 'first' });
      const run = await runs.start({
        sessionId: 'session',
        requestKey: 'request',
        content: '用户输入',
        modelRef: 'test/model',
        loadHistory: async () => [],
        model: {
          async *stream(input) {
            signal = input.signal;
            yield { type: 'reasoning-start', id: 'model-reasoning' };
            yield { type: 'reasoning-delta', id: 'model-reasoning', delta: '暂时离开也保留的推理' };
            await Promise.race([release.promise, once(input.signal, 'abort')]);
            if (input.signal.aborted) yield { type: 'aborted', reason: 'cancelled' };
            else {
              yield { type: 'reasoning-end', id: 'model-reasoning' };
              yield { type: 'text-start', id: 'model-text' };
              yield { type: 'text-delta', id: 'model-text', delta: '完成正文' };
              yield { type: 'text-end', id: 'model-text' };
              yield { type: 'finish' };
            }
          },
        },
      });
      await ready.promise;
      stream.close('first');
      const oldFrames = frames.filter((frame) => frame.subscriptionId === 'first').length;
      assert.equal(signal!.aborted, false);
      assert.equal(database.store.getRun(run.runId)!.status, 'running');
      const reopened = await stream.open({ sessionId: 'session', subscriptionId: 'second' });
      assert.equal(reopened.activeRun!.runId, run.runId);
      assert.equal(reopened.messages.items.at(-1)!.parts[0].text, '暂时离开也保留的推理');
      release.resolve();
      const ended = await terminal.promise;
      assert.equal(ended.type, 'run-finished');
      assert.equal(ended.status, 'completed');
      assert.equal(database.store.getMessage(run.outputMessageId)!.content, '完成正文');
      assert.equal(frames.filter((frame) => frame.subscriptionId === 'first').length, oldFrames);
      assert.ok(
        frames.some((frame) => frame.subscriptionId === 'second' && frame.status === 'complete'),
      );
    } finally {
      release.resolve();
      await runs.dispose();
    }
  });
});

test(
  '旧订阅打开被关闭后同标识重开，旧异步结果不得接管或关闭新订阅',
  { timeout: 5_000 },
  async () => {
    await fixture(async ({ database, store, stream, frames }) => {
      const run = database.store.beginRun(runInput());
      const value = part('text-1', 'text');
      start(stream, run, value);
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const getSession = store.getSession;
      let gated = false;
      store.getSession = async (sessionId) => {
        const session = await getSession(sessionId);
        if (!gated) {
          gated = true;
          entered.resolve();
          await release.promise;
        }
        return session;
      };
      const oldOpening = stream.open({ sessionId: 'session', subscriptionId: 'viewer' });
      const oldResult: Promise<{ accepted?: boolean; error?: { code: string } }> = oldOpening.then(
        () => ({ accepted: true }),
        (error) => ({ error }),
      );
      await entered.promise;
      stream.close('viewer');
      const newSnapshot = await stream.open({ sessionId: 'session', subscriptionId: 'viewer' });
      release.resolve();
      const stale = await oldResult;
      assert.equal(stale.accepted, undefined);
      assert.equal(stale.error!.code, 'subscription-closed');
      delta(stream, run, value, '新订阅仍工作');
      finish(database, stream, run, value);
      assert.ok(
        frames.some(
          (frame) =>
            frame.subscriptionId === 'viewer' &&
            frame.toSequence > newSnapshot.sequence &&
            frame.status === 'complete',
        ),
      );
    });
  },
);

test(
  '终态发布回调关闭订阅并开始新运行，旧会话清理不能删掉新实时尾部',
  { timeout: 5_000 },
  async () => {
    await fixture(async ({ database, stream, onFrame }) => {
      const first = database.store.beginRun(runInput());
      const firstPart = part('text-1', 'text');
      start(stream, first, firstPart);
      delta(stream, first, firstPart, '第一轮');
      await stream.open({ sessionId: 'session', subscriptionId: 'viewer' });
      let next: ChatRun | undefined;
      let nextPart: ChatMessagePart | undefined;
      let reentered = false;
      onFrame((frame) => {
        if (frame.status !== 'complete' || reentered) return;
        reentered = true;
        stream.close('viewer');
        next = database.store.beginRun(runInput(2));
        nextPart = part('reasoning-2');
        start(stream, next, nextPart);
      });
      finish(database, stream, first, firstPart);
      assert.equal(reentered, true);
      delta(stream, next!, nextPart!, '无人订阅时仍接收');
      const snapshot = await stream.open({ sessionId: 'session', subscriptionId: 'next-viewer' });
      assert.equal(snapshot.activeRun!.runId, next!.runId);
      assert.equal(snapshot.messages.items.at(-1)!.parts[0].text, '无人订阅时仍接收');
      assert.equal(snapshot.messages.items.at(-1)!.content, '');
      assert.equal(database.store.getMessage(next!.outputMessageId)!.parts.length, 0);
    });
  },
);

test(
  '异步打开时新运行不在旧历史页中，重新读取后快照包含新运行及尾部',
  { timeout: 5_000 },
  async () => {
    await fixture(async ({ database, store, stream }) => {
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const listMessages = store.listMessages;
      let reads = 0;
      store.listMessages = async (input) => {
        const page = await listMessages(input);
        if (++reads === 1) {
          entered.resolve();
          await release.promise;
        }
        return page;
      };
      const opening = stream.open({ sessionId: 'session', subscriptionId: 'viewer' });
      await entered.promise;
      const run = database.store.beginRun(runInput());
      const value = part('reasoning-1');
      start(stream, run, value);
      delta(stream, run, value, '初次读取后才开始');
      release.resolve();
      const snapshot = await opening;
      assert.ok(reads >= 2, '旧历史页漏掉运行时应重读');
      assert.equal(snapshot.activeRun!.runId, run.runId);
      assert.equal(snapshot.messages.items.length, 2);
      assert.equal(snapshot.messages.items.at(-1)!.messageId, run.outputMessageId);
      assert.equal(snapshot.messages.items.at(-1)!.parts[0].text, '初次读取后才开始');
    });
  },
);

test(
  '异步打开期间旧运行结束且新运行开始，不把旧活跃记录配给新尾部',
  { timeout: 5_000 },
  async () => {
    await fixture(async ({ database, store, stream }) => {
      const first = database.store.beginRun(runInput());
      const firstPart = part('text-1', 'text');
      start(stream, first, firstPart);
      delta(stream, first, firstPart, '旧运行');
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const getMessage = store.getMessage;
      let reads = 0;
      store.getMessage = async (messageId) => {
        const message = await getMessage(messageId);
        if (messageId === first.outputMessageId && ++reads === 1) {
          entered.resolve();
          await release.promise;
        }
        return message;
      };
      const opening = stream.open({ sessionId: 'session', subscriptionId: 'viewer' });
      await entered.promise;
      finish(database, stream, first, firstPart);
      const next = database.store.beginRun(runInput(2));
      const value = part('reasoning-2');
      start(stream, next, value);
      delta(stream, next, value, '当前运行');
      release.resolve();
      const snapshot = await opening;
      assert.equal(snapshot.activeRun!.runId, next.runId);
      assert.equal(
        snapshot.messages.items.find((message) => message.messageId === first.outputMessageId)!
          .status,
        'complete',
      );
      assert.equal(snapshot.messages.items.at(-1)!.messageId, next.outputMessageId);
      assert.equal(snapshot.messages.items.at(-1)!.parts[0].text, '当前运行');
    });
  },
);

test('快照分块独立复制，修改返回值不改实时累计内容或其他快照', { timeout: 5_000 }, async () => {
  await fixture(async ({ database, stream }) => {
    const run = database.store.beginRun(runInput());
    const value = part('reasoning-1');
    start(stream, run, value);
    delta(stream, run, value, '后台原文');
    const first = await stream.open({ sessionId: 'session', subscriptionId: 'first' });
    first.messages.items.at(-1)!.parts[0].text = '外部篡改';
    first.messages.items.at(-1)!.parts[0].partId = '外部身份';
    first.messages.items.at(-1)!.parts.push(part('外部新增'));
    delta(stream, run, value, '继续');
    const second = await stream.open({ sessionId: 'session', subscriptionId: 'second' });
    assert.equal(second.messages.items.at(-1)!.parts.length, 1);
    assert.equal(second.messages.items.at(-1)!.parts[0].partId, 'reasoning-1');
    assert.equal(second.messages.items.at(-1)!.parts[0].text, '后台原文继续');
    assert.equal(first.messages.items.at(-1)!.parts[0].text, '外部篡改');
  });
});

test('已完成历史快照也不借用仓储返回的可变分块引用', { timeout: 5_000 }, async () => {
  await fixture(async ({ database, store, stream }) => {
    const run = database.store.beginRun(runInput());
    database.store.finishRun({
      runId: run.runId,
      revision: 1,
      parts: [part('reasoning-1', 'reasoning', '历史推理', 'complete')],
      status: 'completed',
    });
    const stored = database.store.getMessage(run.outputMessageId);
    const getMessage = store.getMessage;
    store.getMessage = async (messageId) =>
      messageId === run.outputMessageId ? stored : getMessage(messageId);
    const first = await stream.open({ sessionId: 'session', subscriptionId: 'first' });
    first.messages.items.at(-1)!.parts[0].text = '不能污染仓储副本';
    const second = await stream.open({ sessionId: 'session', subscriptionId: 'second' });
    assert.equal(stored!.parts[0].text, '历史推理');
    assert.equal(second.messages.items.at(-1)!.parts[0].text, '历史推理');
    assert.notEqual(first.messages.items.at(-1)!.parts, second.messages.items.at(-1)!.parts);
  });
});

test('捕获快照时排空批次触发新运行，必须重读新消息页后再返回水位', { timeout: 5_000 }, async () => {
  await fixture(async ({ database, stream, onFrame }) => {
    const first = database.store.beginRun(runInput());
    const firstPart = part('text-1', 'text');
    start(stream, first, firstPart);
    await stream.open({ sessionId: 'session', subscriptionId: 'first-viewer' });
    delta(stream, first, firstPart, '触发捕获前排空');
    let next: ChatRun | undefined;
    let nextPart: ChatMessagePart | undefined;
    let reentered = false;
    onFrame((frame) => {
      if (reentered || !frame.chunks.some((chunk) => chunk.type === 'text-delta')) return;
      reentered = true;
      finish(database, stream, first, firstPart);
      next = database.store.beginRun(runInput(2));
      nextPart = part('reasoning-2');
      start(stream, next, nextPart);
      delta(stream, next, nextPart, '排空回调期间的新尾部');
    });
    const snapshot = await stream.open({ sessionId: 'session', subscriptionId: 'next-viewer' });
    assert.equal(reentered, true);
    assert.equal(snapshot.activeRun!.runId, next!.runId);
    assert.equal(snapshot.messages.items.at(-1)!.messageId, next!.outputMessageId);
    assert.equal(snapshot.messages.items.at(-1)!.parts[0].text, '排空回调期间的新尾部');
    assert.equal(
      snapshot.messages.items.find((message) => message.messageId === first.outputMessageId)!
        .status,
      'complete',
    );
  });
});

test(
  '真实 Chat Completions SDK 归一化厂商重复标识，交替内容保留独立后台分块',
  { timeout: 5_000 },
  async () => {
    await fixture(async ({ database, store, stream }) => {
      const offering = getOfferingsOfProvider('minimax-cn').find(
        (value) => value.apiModelId === 'MiniMax-M3',
      );
      assert.ok(offering);
      const frame = (delta: Record<string, unknown>, finishReason: string | null = null) =>
        `data: ${JSON.stringify({
          id: 'sdk-reused-content-id',
          object: 'chat.completion.chunk',
          created: 1,
          model: offering.apiModelId,
          choices: [{ index: 0, delta, finish_reason: finishReason }],
        })}\n\n`;
      const wire =
        frame({ role: 'assistant' }) +
        frame({ reasoning_content: '推理一' }) +
        frame({ content: '正文一' }) +
        frame({ reasoning_content: '推理二' }) +
        frame({ content: '正文二' }) +
        frame({}, 'stop') +
        'data: [DONE]\n\n';
      const driver = await createModelDriver(
        {
          offeringId: offering.id,
          protocol: 'chat-completions',
          apiKey: 'local-regression-test-only',
          baseURL: 'http://127.0.0.1:8199/sdk-id-reuse',
          settings: { maxOutputTokens: 128 },
        },
        undefined,
        {
          fetch: async () =>
            new Response(wire, { headers: { 'content-type': 'text/event-stream' } }),
        },
      );
      const modelEvents: ModelEvent[] = [];
      const terminal = Promise.withResolvers<RunEvent>();
      const runs = createRunController({
        store,
        emit(event) {
          stream.apply(event);
          if (event.type === 'run-finished' || event.type === 'run-unconfirmed')
            terminal.resolve(event);
        },
      });
      try {
        const run = await runs.start({
          sessionId: 'session',
          requestKey: 'sdk-id-reuse',
          content: '交替内容测试',
          modelRef: offering.id,
          loadHistory: async () => [],
          model: {
            async *stream(input) {
              for await (const event of driver.stream(input)) {
                modelEvents.push(event);
                yield event;
              }
            },
          },
        });
        const ended = await terminal.promise;
        assert.equal(ended.type, 'run-finished');
        assert.equal(ended.status, 'completed');
        const starts = modelEvents.filter(
          (event) => event.type === 'reasoning-start' || event.type === 'text-start',
        );
        assert.deepEqual(
          starts.map(({ type }) => type),
          ['reasoning-start', 'text-start', 'reasoning-start', 'text-start'],
        );
        // compatible 适配器复用标签；ai@7 的上层流为后续片段重新分配关联标识。
        assert.equal(new Set(starts.map(({ id }) => id)).size, 4);
        const output = database.store.getMessage(run.outputMessageId)!;
        assert.deepEqual(
          output.parts.map(({ kind, text, ordinal, state }) => ({ kind, text, ordinal, state })),
          [
            { kind: 'reasoning', text: '推理一', ordinal: 0, state: 'complete' },
            { kind: 'text', text: '正文一', ordinal: 1, state: 'complete' },
            { kind: 'reasoning', text: '推理二', ordinal: 2, state: 'complete' },
            { kind: 'text', text: '正文二', ordinal: 3, state: 'complete' },
          ],
        );
        assert.equal(new Set(output.parts.map(({ partId }) => partId)).size, 4);
        assert.equal(output.content, '正文一正文二');
      } finally {
        await runs.dispose();
      }
    });
  },
);

test(
  '终态写入未确认时无人订阅也保留实时尾部，重开不能误显示运行中',
  { timeout: 5_000 },
  async () => {
    await fixture(async ({ database, store, stream }) => {
      const terminal = Promise.withResolvers<RunEvent>();
      const runs = createRunController({
        store: {
          ...store,
          async saveOutput() {
            throw new Error('本次内容快照未提交');
          },
          async finishRun() {
            throw new Error('本次终态未提交');
          },
        },
        emit(event) {
          stream.apply(event);
          if (event.type === 'run-unconfirmed') terminal.resolve(event);
        },
      });
      try {
        const run = await runs.start({
          sessionId: 'session',
          requestKey: 'unconfirmed',
          content: '写入失败测试',
          modelRef: 'test/model',
          loadHistory: async () => [],
          model: {
            async *stream() {
              yield { type: 'reasoning-start', id: 'model-reasoning' };
              yield {
                type: 'reasoning-delta',
                id: 'model-reasoning',
                delta: '尚未持久确认的可见推理',
              };
              yield { type: 'reasoning-end', id: 'model-reasoning' };
              yield { type: 'text-start', id: 'model-text' };
              yield { type: 'text-delta', id: 'model-text', delta: '尚未持久确认的正文' };
              yield { type: 'text-end', id: 'model-text' };
              yield { type: 'finish' };
            },
          },
        });
        await terminal.promise;
        assert.equal(database.store.getRun(run.runId)!.status, 'running');
        assert.equal(database.store.getMessage(run.outputMessageId)!.parts.length, 0);
        const snapshot = await stream.open({ sessionId: 'session', subscriptionId: 'viewer' });
        const output = snapshot.messages.items.at(-1)!;
        assert.equal(output.status, 'interrupted');
        assert.equal(output.content, '尚未持久确认的正文');
        assert.equal(output.parts[0].text, '尚未持久确认的可见推理');
        assert.equal(snapshot.activeRun, null);
        stream.close('viewer');
        const reopened = await stream.open({ sessionId: 'session', subscriptionId: 'reopened' });
        assert.equal(reopened.messages.items.at(-1)!.status, 'interrupted');
        assert.equal(reopened.messages.items.at(-1)!.parts[0].text, '尚未持久确认的可见推理');
      } finally {
        await assert.rejects(runs.dispose(), { code: 'conversation-storage-failed' });
      }
    });
  },
);

test('打开等待期间新运行快速完成，不能返回旧空消息页配新终态水位', { timeout: 5_000 }, async () => {
  await fixture(async ({ database, store, stream }) => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const listMessages = store.listMessages;
    let reads = 0;
    store.listMessages = async (input) => {
      const page = await listMessages(input);
      if (++reads === 1) {
        entered.resolve();
        await release.promise;
      }
      return page;
    };
    const opening = stream.open({ sessionId: 'session', subscriptionId: 'viewer' });
    await entered.promise;
    const run = database.store.beginRun(runInput());
    const value = part('text-1', 'text');
    start(stream, run, value);
    delta(stream, run, value, '等待期间已经完整完成');
    finish(database, stream, run, value);
    release.resolve();
    const snapshot = await opening;
    assert.ok(reads >= 2, '已完成live消息缺页也必须重读');
    assert.equal(snapshot.activeRun, null);
    assert.equal(snapshot.messages.items.length, 2);
    assert.equal(snapshot.messages.items.at(-1)!.messageId, run.outputMessageId);
    assert.equal(snapshot.messages.items.at(-1)!.content, '等待期间已经完整完成');
    assert.equal(snapshot.messages.items.at(-1)!.status, 'complete');
  });
});

test(
  '未确认回执后核对真实持久终态，清理提示且返回分块不污染内部副本',
  { timeout: 5_000 },
  async () => {
    await fixture(async ({ database, store, stream }) => {
      const terminal = Promise.withResolvers<RunEvent>();
      const runs = createRunController({
        store: {
          ...store,
          async finishRun(input) {
            await store.finishRun(input);
            throw new Error('终态已提交但回执丢失');
          },
        },
        emit(event) {
          stream.apply(event);
          if (event.type === 'run-unconfirmed') terminal.resolve(event);
        },
      });
      try {
        const run = await runs.start({
          sessionId: 'session',
          requestKey: 'committed-unconfirmed',
          content: '已保存终态核对',
          modelRef: 'test/model',
          loadHistory: async () => [],
          model: {
            async *stream() {
              yield { type: 'reasoning-start', id: 'reasoning-1' };
              yield { type: 'reasoning-delta', id: 'reasoning-1', delta: '数据库中确认保存的推理' };
              yield { type: 'reasoning-end', id: 'reasoning-1' };
              yield { type: 'text-delta', delta: '核对完成' };
              yield { type: 'finish' };
            },
          },
        });
        await terminal.promise;
        assert.equal(database.store.getRun(run.runId)!.status, 'completed');
        const first = await stream.open({ sessionId: 'session', subscriptionId: 'first' });
        assert.equal(first.activeRun, null);
        assert.equal(first.errorCode, undefined);
        assert.equal(first.messages.items.at(-1)!.status, 'complete');
        first.messages.items.at(-1)!.parts[0].text = '不能污染核对后的累计副本';
        first.messages.items.at(-1)!.parts[0].partId = '不能污染身份';
        const second = await stream.open({ sessionId: 'session', subscriptionId: 'second' });
        assert.equal(second.messages.items.at(-1)!.parts[0].text, '数据库中确认保存的推理');
        assert.equal(
          second.messages.items.at(-1)!.parts[0].partId,
          database.store.getMessage(run.outputMessageId)!.parts[0].partId,
        );
        assert.equal(second.messages.items.at(-1)!.status, 'complete');
        assert.equal(second.errorCode, undefined);
      } finally {
        await assert.rejects(runs.dispose(), { code: 'conversation-storage-failed' });
      }
    });
  },
);
