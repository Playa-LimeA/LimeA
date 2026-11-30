import assert from 'node:assert/strict';
import test from 'node:test';
import type { MemoryBucket, MemorySettings } from '../../shared/contracts/memory.ts';
import type { MessageRecord, RunRecord } from '../ports/conversation-store.ts';
import {
  createNextMessageSuggestions,
  type NextMessageSuggestionAttempt,
  type NextMessageSuggestionModel,
} from './next-message-suggestions.ts';

const run: RunRecord = {
  runId: 'run',
  sessionId: 'session',
  requestKey: 'request',
  inputMessageId: 'user',
  outputMessageId: 'assistant',
  modelRef: null,
  source: 'user',
  status: 'completed',
  startedAt: 10,
  finishedAt: 11,
  errorCode: null,
};

function message(role: MessageRecord['role'], content: string, sequence: number): MessageRecord {
  return {
    sessionId: run.sessionId,
    runId: run.runId,
    messageId: role,
    role,
    status: 'complete',
    sequence,
    revision: 1,
    preview: '',
    contentLength: content.length,
    content,
    createdAt: 10,
    updatedAt: 11,
    parts: [],
  };
}

function fixture(
  overrides: Partial<Parameters<typeof createNextMessageSuggestions>[0]> = {},
  checks: {
    onLatest?: (count: number) => void;
    onSave?: (attempt: NextMessageSuggestionAttempt) => void;
  } = {},
) {
  let latestReads = 0;
  const user = message('user', '修好输入框的四项问题', 1);
  const assistant = message('assistant', '不应该传出工具或过程全文', 2);
  assistant.parts = [
    {
      partId: 'final',
      kind: 'text',
      ordinal: 0,
      text: '四项修好了，测试通过，尚未审查。',
      state: 'complete',
      startedAt: 10,
      endedAt: 11,
    },
  ];
  const controller = new AbortController();
  const receipts: NextMessageSuggestionAttempt[] = [];
  const calls: Parameters<NextMessageSuggestionModel['generate']>[0][] = [];
  const invalidations: string[] = [];
  const memorySettings: MemorySettings = {
    enabled: true,
    profileEnabled: true,
    workspaceEnabled: true,
    characterEnabled: true,
    pluginsEnabled: true,
    modelSelection: null,
    modelFingerprint: null,
    revision: 1,
    dataRevision: 1,
    rulesVersion: 1,
  };
  const bucket = (kind: MemoryBucket['kind'], text: string): MemoryBucket => ({
    bucketId: kind,
    kind,
    scopeKey: kind,
    enabled: true,
    epoch: 1,
    version: 1,
    leaseGeneration: 0,
    entries: [
      {
        entryId: kind,
        revision: 1,
        text,
        locked: true,
        position: 0,
        updatedAt: 10,
        classification: 'preference',
      },
    ],
  });
  const buckets = [bucket('workspace', '集成分支是 dev'), bucket('character', '角色记忆不要传出')];
  const messages = new Map([
    [user.messageId, user],
    [assistant.messageId, assistant],
  ]);
  const service = createNextMessageSuggestions({
    store: {
      async getRun(id) {
        return id === run.runId ? run : null;
      },
      async getSession(id) {
        return id === run.sessionId
          ? { sessionId: id, title: '', preview: '', createdAt: 10, updatedAt: 11 }
          : null;
      },
      async getActiveRun() {
        checks.onLatest?.(++latestReads);
        return null;
      },
      async listMessages() {
        return { items: [assistant], nextCursor: null };
      },
      async getMessage(id) {
        return messages.get(id) ?? null;
      },
    },
    async readMemory() {
      return { settings: memorySettings, buckets };
    },
    async snapshot() {
      return {
        settings: {
          enabled: true,
          nextMessageSuggestions: true,
          autoTitle: false,
          selection: { profileId: 'profile', offeringId: 'assistance/model' },
        },
        signal: controller.signal,
      };
    },
    async resolveModel() {
      return {
        promptBytes: 4096,
        async generate(input) {
          calls.push(input);
          assert.equal(receipts.at(-1)?.status, 'requesting');
          return '找子代理审查一下。';
        },
      };
    },
    async saveAttempt(attempt) {
      receipts.push({ ...attempt });
      checks.onSave?.(attempt);
    },
    invalidate(input) {
      invalidations.push(input.requestId);
    },
    ...overrides,
  });
  const request = (requestId = 'prediction') =>
    service.request({ type: 'start', runId: run.runId, sessionId: run.sessionId, requestId });
  const complete = () => {
    service.admit(run);
    service.finish(run.runId, true);
  };
  return {
    service,
    request,
    complete,
    receipts,
    calls,
    invalidations,
    controller,
    memorySettings,
    buckets,
  };
}

test('只领取后台确认的新完成轮次，分开系统指令与当前对话，过滤角色和过渡正文', async () => {
  const f = fixture();
  assert.equal(await f.request(), null);
  f.complete();
  assert.equal(await f.request(), '找子代理审查一下。');
  assert.equal(await f.request('duplicate'), null);
  assert.equal(f.calls.length, 1);
  assert.match(f.calls[0]!.instructions, /Predict the next message/);
  assert.deepEqual(JSON.parse(f.calls[0]!.data), {
    memory: [{ kind: 'workspace', text: '集成分支是 dev' }],
    latestExchange: { user: '修好输入框的四项问题', assistant: '四项修好了，测试通过，尚未审查。' },
  });
  assert.deepEqual(
    f.receipts.map((item) => item.status),
    ['requesting', 'completed'],
  );
  f.controller.abort();
  assert.deepEqual(f.invalidations, ['prediction']);
  await f.service.dispose();
});

test('读取记忆异常时保持单次生成，写意图失败时跳过生成', async () => {
  const f = fixture({
    async readMemory() {
      throw new Error('unavailable');
    },
  });
  f.complete();
  assert.ok(await f.request());
  assert.equal('memory' in JSON.parse(f.calls[0]!.data), false);
  await f.service.dispose();

  const blocked = fixture({
    async saveAttempt() {
      throw new Error('cannot write');
    },
  });
  blocked.complete();
  assert.equal(await blocked.request(), null);
  assert.equal(blocked.calls.length, 0);
  await blocked.service.dispose();
});

test('取消或删除已发送的记忆后丢弃返回结果', async () => {
  for (const cancel of [true, false]) {
    const started = Promise.withResolvers<AbortSignal>();
    const response = Promise.withResolvers<string>();
    const f = fixture({
      async resolveModel() {
        return {
          promptBytes: 4096,
          async generate(input) {
            started.resolve(input.signal);
            return response.promise;
          },
        };
      },
    });
    f.complete();
    const result = f.request();
    const signal = await started.promise;
    if (cancel) {
      await f.service.request({ type: 'cancel', requestId: 'prediction' });
      assert.equal(signal.aborted, true);
    } else f.buckets[0]!.entries[0]!.revision++;
    response.resolve('请找子代理审查一下。');
    assert.equal(await result, null);
    assert.deepEqual(
      f.receipts.map((item) => item.status),
      ['requesting', cancel ? 'cancelled' : 'completed'],
    );
    await f.service.dispose();
  }
});

test('最终检查期间停用的记忆不再派发，结算期间停用的结果不再显示', async () => {
  const beforeDispatch = fixture(
    {},
    {
      onLatest(count) {
        if (count === 3) beforeDispatch.memorySettings.enabled = false;
      },
    },
  );
  beforeDispatch.complete();
  assert.ok(await beforeDispatch.request());
  assert.equal('memory' in JSON.parse(beforeDispatch.calls[0]!.data), false);
  await beforeDispatch.service.dispose();

  const beforeDisplay = fixture(
    {},
    {
      onSave(attempt) {
        if (attempt.status === 'completed') beforeDisplay.memorySettings.enabled = false;
      },
    },
  );
  beforeDisplay.complete();
  assert.equal(await beforeDisplay.request(), null);
  assert.ok('memory' in JSON.parse(beforeDisplay.calls[0]!.data));
  assert.equal(beforeDisplay.receipts.at(-1)?.status, 'completed');
  await beforeDisplay.service.dispose();
});
