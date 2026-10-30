import assert from 'node:assert/strict';
import test from 'node:test';
import { ContextCompactionError, summarizeContext } from './context-compaction.ts';
import { compactionThreshold } from '../../harness/core/context-usage.ts';

test('触发点为普通输出及窗口保留余量', () => {
  assert.equal(compactionThreshold(32000, 100, 8192), 20608);
  assert.equal(compactionThreshold(32000, 20, 8192), 6400);
  assert.equal(compactionThreshold(32000, 80, 32000), 0);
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

test('可重试失败和输出截断会重新请求摘要，认证等不可重试失败不会重试', async () => {
  for (const reason of ['transient', 'length', 'not-retryable'] as const) {
    let calls = 0;
    let retries = 0;
    const operation = summarizeContext({
      model: {
        contextWindow: 8192,
        async *stream() {
          calls++;
          if (calls === 1) {
            if (reason === 'length') yield { type: 'finish', finishReason: 'length' };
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
      onRetry: async () => {
        retries++;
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
