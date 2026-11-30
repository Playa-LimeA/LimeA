import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';
import type { ModelDriver } from '../../harness/ports/model-driver.ts';
import type { RunRecord } from '../../harness/ports/run-store.ts';
import { createAutoSessionTitleService } from './auto-session-title.ts';

const run = {
  sessionId: 'new-work-session',
  inputMessageId: 'first-message',
  outputMessageId: 'reply',
  runId: 'first-run',
  requestKey: 'first-request',
  modelRef: null,
  status: 'running',
  startedAt: 1,
  finishedAt: null,
  errorCode: null,
} satisfies RunRecord;

async function requestTitle(
  content: string,
  limits: Pick<ModelDriver, 'contextWindow' | 'maxOutputTokens'>,
) {
  const inputs: Parameters<ModelDriver['stream']>[0][] = [];
  const titles: string[] = [];
  const signal = new AbortController().signal;
  const service = createAutoSessionTitleService({
    snapshot: async () => ({
      settings: {
        enabled: true,
        autoTitle: true,
        nextMessageSuggestions: false,
        selection: { profileId: 'fast-profile', offeringId: 'fast-model' },
      },
      signal,
    }),
    resolveModel: async () => ({
      ...limits,
      async *stream(input) {
        inputs.push(input);
        yield { type: 'text-delta', delta: '协作规划' };
        yield { type: 'finish', finishReason: 'stop' };
      },
    }),
    commitIfCurrent: async (_signal, commit) => commit(),
    store: {
      claimAutoSessionTitle: async () => true,
      async commitAutoSessionTitle({ title }) {
        titles.push(title);
        return true;
      },
    },
    changed: () => {},
  });
  try {
    service.prepare(content)?.(run);
    await setImmediate();
    return { inputs, titles };
  } finally {
    await service.dispose();
  }
}

test('辅助标题沿用模型档案的较低输出上限', async () => {
  const { inputs, titles } = await requestTitle('讨论如何协作', { maxOutputTokens: 16 });
  assert.deepEqual(titles, ['协作规划']);
  assert.equal(inputs[0]?.summaryMaxOutputTokens, 16);
});

test('小窗口仍可生成标题，并按包含转义的请求大小缩短正文', async () => {
  const contextWindow = 1536;
  const content = '讨论如何协作 ' + '中文\\"\n🙂'.repeat(200);
  const { inputs, titles } = await requestTitle(content, { contextWindow });
  assert.deepEqual(titles, ['协作规划']);
  assert.equal(inputs.length, 1);
  const { messages, summaryMaxOutputTokens } = inputs[0]!;
  const prompt = messages[0]?.content;
  assert.ok(typeof prompt === 'string');
  assert.equal(summaryMaxOutputTokens, 96);
  assert.ok(Buffer.byteLength(prompt, 'utf8') + summaryMaxOutputTokens <= 1228);
  const quotedMessage = prompt.split('\n\n', 2)[1]!;
  const shortened = JSON.parse(quotedMessage) as string;
  assert.ok(content.startsWith(shortened));
  assert.ok(shortened.startsWith('讨论如何协作'));
  assert.ok(shortened.length < content.length);
  assert.ok(Buffer.byteLength(shortened, 'utf8') <= 1024);
});
