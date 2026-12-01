import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { NextMessageSuggestionAttempt } from '../../application/conversations/next-message-suggestions.ts';
import {
  createNextMessageSuggestionAttemptStore,
  createNextMessageSuggestionModel,
} from './next-message-suggestion-runtime.ts';

test('辅助档案的自定义窗口参与预算，思考映射不进入严格的连接契约', async () => {
  const model = await createNextMessageSuggestionModel(
    {
      offeringId: 'deepseek/deepseek-flash',
      apiKey: 'test',
      protocol: 'chat-completions',
      settings: { maxOutputTokens: 16 },
      contextWindow: 1536,
      reasoningOverride: {
        protocol: 'chat-completions',
        levels: ['low'],
        defaultLevel: 'low',
        allowOff: false,
        mapping: 'custom',
      },
    },
    globalThis.fetch,
  );
  assert.equal(model.promptBytes, Math.floor(1536 * 0.8) - 16);
});

test('新实例写入请求前另存上次未知结果，后续正常完成不会覆盖它', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-suggestion-receipt-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const first: NextMessageSuggestionAttempt = {
    runId: 'first',
    modelId: 'auxiliary',
    startedAt: 1,
    finishedAt: null,
    status: 'requesting',
  };
  await createNextMessageSuggestionAttemptStore(directory)(first);
  const store = createNextMessageSuggestionAttemptStore(directory);
  const second: NextMessageSuggestionAttempt = { ...first, runId: 'second', startedAt: 2 };
  await store(second);
  await store({ ...second, finishedAt: 3, status: 'completed' });
  const latest = JSON.parse(
    await readFile(join(directory, 'next-message-suggestion-attempt.json'), 'utf8'),
  );
  const unknown = JSON.parse(
    await readFile(join(directory, 'next-message-suggestion-unknown.json'), 'utf8'),
  );
  assert.deepEqual(latest, { ...second, finishedAt: 3, status: 'completed' });
  assert.deepEqual({ ...unknown, finishedAt: null }, { ...first, status: 'unknown' });
  assert.equal(typeof unknown.finishedAt, 'number');
});
