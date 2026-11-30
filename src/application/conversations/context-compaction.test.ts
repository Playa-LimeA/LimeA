import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ContextCompactionError,
  ContextCompactionLimitError,
  MAX_CONTEXT_COMPACTION_REQUESTS,
  summarizeContext,
  summarizeContextPage,
} from './context-compaction.ts';
import { compactionThreshold } from '../../harness/core/context-usage.ts';

test('触发点为普通输出及窗口保留余量', () => {
  assert.equal(compactionThreshold(32000, 100, 8192), 20608);
  assert.equal(compactionThreshold(32000, 20, 8192), 6400);
  assert.equal(compactionThreshold(32000, 80, 32000), 0);
});

test('历史必然超过请求上限时在请求前停止', async () => {
  let calls = 0;
  let attempts = 0;
  await assert.rejects(
    summarizeContext({
      model: {
        contextWindow: 2048,
        async *stream() {
          calls++;
          yield { type: 'finish', finishReason: 'stop' };
        },
      },
      history: [{ role: 'user', content: 'a'.repeat(MAX_CONTEXT_COMPACTION_REQUESTS * 819) }],
      signal: new AbortController().signal,
      onAttemptStart: async () => {
        attempts++;
      },
    }),
    ContextCompactionLimitError,
  );
  assert.equal(calls, 0);
  assert.equal(attempts, 0);
});

test('同一轮次共享请求预算，摘要增长导致超限也不多发请求', async () => {
  let calls = 0;
  let intermediate = 0;
  const requestBudget = { remaining: 2 };
  await assert.rejects(
    summarizeContext({
      model: {
        contextWindow: 2048,
        async *stream() {
          calls++;
          yield { type: 'text-delta', delta: '中'.repeat(136) };
          yield { type: 'finish', finishReason: 'stop' };
        },
      },
      history: [{ role: 'user', content: 'a'.repeat(1200) }],
      signal: new AbortController().signal,
      requestBudget,
      onIntermediate: async () => {
        intermediate++;
      },
    }),
    ContextCompactionLimitError,
  );
  assert.equal(calls, 2);
  assert.equal(intermediate, 2);
  assert.equal(requestBudget.remaining, 0);
  await assert.rejects(
    summarizeContext({
      model: {
        contextWindow: 2048,
        async *stream() {
          calls++;
          yield { type: 'finish', finishReason: 'stop' };
        },
      },
      history: [{ role: 'user', content: '短内容' }],
      signal: new AbortController().signal,
      requestBudget,
    }),
    ContextCompactionLimitError,
  );
  assert.equal(calls, 2);
});

test('重试使用同一请求预算，耗尽后不创建新尝试', async () => {
  const requestBudget = { remaining: 1 };
  let attempts = 0;
  let calls = 0;
  let failures = 0;
  await assert.rejects(
    summarizeContext({
      model: {
        contextWindow: 8192,
        async *stream() {
          calls++;
          yield { type: 'error', code: 'api-error', retryable: true };
        },
      },
      history: [{ role: 'user', content: '短历史' }],
      signal: new AbortController().signal,
      retryCount: 1,
      requestBudget,
      onAttemptStart: async () => {
        attempts++;
      },
      onRetry: async () => {
        failures++;
      },
    }),
    ContextCompactionLimitError,
  );
  assert.equal(calls, 1);
  assert.equal(attempts, 1);
  assert.equal(failures, 1);
  assert.equal(requestBudget.remaining, 0);
});

test('摘要拒绝被截断或不完整的模型输出', async () => {
  for (const finishReason of ['length', undefined]) {
    await assert.rejects(
      summarizeContext({
        model: {
          async *stream() {
            yield { type: 'text-delta', delta: '不完整的摘要' };
            yield { type: 'finish', ...(finishReason ? { finishReason } : {}) };
          },
        },
        history: [{ role: 'user', content: '历史' }],
        signal: new AbortController().signal,
      }),
      ContextCompactionError,
    );
  }
});

test('摘要结束后立即取消，仍保留已报告的用量', async () => {
  const controller = new AbortController();
  const usage = {
    inputTokens: 100,
    outputTokens: 20,
    totalTokens: 120,
    reasoningTokens: null,
    cacheReadTokens: null,
    cacheWriteTokens: null,
  };
  await assert.rejects(
    summarizeContext({
      model: {
        async *stream() {
          yield { type: 'text-delta', delta: '摘要' };
          yield { type: 'finish', finishReason: 'stop', usage };
          controller.abort();
        },
      },
      history: [{ role: 'user', content: '旧对话' }],
      signal: controller.signal,
    }),
    (error) => error instanceof ContextCompactionError && error.usage?.totalTokens === 120,
  );
});

test('历史摘要仍拒绝不足 2048 词元的窗口', async () => {
  let calls = 0;
  await assert.rejects(
    summarizeContextPage({
      model: {
        contextWindow: 1536,
        async *stream() {
          calls++;
          yield { type: 'text-delta', delta: '摘要结果' };
          yield { type: 'finish', finishReason: 'stop' };
        },
      },
      prompt: '历史摘要',
      maxOutputTokens: 16,
      maxOutputBytes: 64,
      signal: new AbortController().signal,
    }),
    ContextCompactionError,
  );
  assert.equal(calls, 0);
});

test('摘要失败回执保留模型同时报告的用量', async () => {
  const usage = {
    inputTokens: 100,
    outputTokens: 20,
    totalTokens: 120,
    reasoningTokens: null,
    cacheReadTokens: null,
    cacheWriteTokens: null,
  };
  await assert.rejects(
    summarizeContextPage({
      model: {
        async *stream() {
          yield { type: 'error', code: 'model-output-blocked', usage };
        },
      },
      prompt: '历史摘要',
      maxOutputTokens: 16,
      maxOutputBytes: 64,
      signal: new AbortController().signal,
    }),
    (error) => error instanceof ContextCompactionError && error.usage === usage,
  );
});

test('长历史按模型窗口分段摘要，逐段传递摘要并记账', async () => {
  const requests: Array<{ text: string; output: number | undefined }> = [];
  let intermediate = 0;
  const result = await summarizeContext({
    model: {
      contextWindow: 4096,
      async *stream(input) {
        requests.push({
          text: String(input.messages[0]?.content),
          output: input.summaryMaxOutputTokens,
        });
        yield { type: 'text-delta', delta: `摘要${requests.length}` };
        yield { type: 'finish', finishReason: 'stop' };
      },
    },
    previousSummary: '更早的摘要',
    history: [{ role: 'user', content: '历史'.repeat(4000) }],
    signal: new AbortController().signal,
    onIntermediate: async () => {
      intermediate++;
    },
  });
  assert.ok(requests.length > 1);
  assert.equal(intermediate, requests.length - 1);
  assert.equal(result.text, `摘要${requests.length}`);
  assert.match(requests[0]!.text, /更早的摘要/);
  for (const [index, request] of requests.entries()) {
    assert.ok(Buffer.byteLength(request.text) + request.output! <= 4096 * 0.8);
    if (index > 0) assert.match(request.text, new RegExp(`摘要${index}`));
  }
});

test('小窗口中文摘要为下一段留空间，字数限制不超过输出预算', async () => {
  for (const contextWindow of [4096, 8192]) {
    let calls = 0;
    const result = await summarizeContext({
      model: {
        contextWindow,
        async *stream(input) {
          calls++;
          const prompt = String(input.messages[0]?.content);
          const limit = Number(/最多 (\d+) 字/u.exec(prompt)?.[1]);
          assert.ok(limit > 0 && limit <= input.summaryMaxOutputTokens! * 0.65);
          assert.ok(
            Buffer.byteLength(prompt) + input.summaryMaxOutputTokens! <= contextWindow * 0.8,
          );
          yield { type: 'text-delta', delta: '中'.repeat(limit) };
          yield { type: 'finish', finishReason: 'stop' };
        },
      },
      history: [{ role: 'user', content: '历史'.repeat(5000) }],
      signal: new AbortController().signal,
    });
    assert.ok(calls > 2);
    assert.ok(result.text.length > 0);
  }
});

test('摘要超过预留空间时重试，不将过长摘要用于下一段', async () => {
  let calls = 0;
  let retries = 0;
  const result = await summarizeContext({
    model: {
      contextWindow: 4096,
      async *stream(input) {
        calls++;
        const prompt = String(input.messages[0]?.content);
        if (calls > 1) assert.doesNotMatch(prompt, /中{400}/u);
        yield { type: 'text-delta', delta: calls === 1 ? '中'.repeat(400) : '短摘要' };
        yield { type: 'finish', finishReason: 'stop' };
      },
    },
    history: [{ role: 'user', content: '历史'.repeat(1000) }],
    signal: new AbortController().signal,
    retryCount: 1,
    onRetry: async () => {
      retries++;
    },
  });
  assert.equal(retries, 1);
  assert.equal(result.text, '短摘要');
});

test('可重试失败和输出截断会重新请求摘要，认证等不可重试失败不会重试', async () => {
  for (const reason of ['transient', 'length', 'not-retryable'] as const) {
    let calls = 0;
    let retries = 0;
    const reportedUsage = {
      inputTokens: 100,
      outputTokens: 20,
      totalTokens: 120,
      reasoningTokens: null,
      cacheReadTokens: null,
      cacheWriteTokens: null,
    };
    const operation = summarizeContext({
      model: {
        contextWindow: 8192,
        async *stream() {
          calls++;
          if (calls === 1) {
            if (reason === 'length')
              yield { type: 'finish', finishReason: 'length', usage: reportedUsage };
            else yield { type: 'error', code: 'api-error', retryable: reason === 'transient' };
          } else {
            yield { type: 'text-delta', delta: '摘要' };
            yield { type: 'finish', finishReason: 'stop' };
          }
        },
      },
      history: [{ role: 'user', content: '历史' }],
      signal: new AbortController().signal,
      retryCount: 1,
      onRetry: async (usage) => {
        retries++;
        if (reason === 'length') assert.deepEqual(usage, reportedUsage);
      },
    });
    if (reason === 'not-retryable') {
      await assert.rejects(operation, ContextCompactionError);
      assert.equal(calls, 1);
      assert.equal(retries, 0);
    } else {
      assert.equal((await operation).text, '摘要');
      assert.equal(calls, 2);
      assert.equal(retries, 1);
    }
  }
});
