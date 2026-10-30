import assert from 'node:assert/strict';
import test from 'node:test';
import { ContextCompactionError, summarizeContext } from './context-compaction.ts';

test('摘要拒绝被截断或不完整的模型输出', async () => {
  for (const finishReason of ['length', undefined]) {
    await assert.rejects(
      summarizeContext({
        model: {
          async *stream() {
            yield { type: 'text-delta', delta: '不完整的摘要' };
            if (finishReason) yield { type: 'finish', finishReason };
          },
        },
        history: [{ role: 'user', content: '历史' }],
        signal: new AbortController().signal,
      }),
      ContextCompactionError,
    );
  }
});
