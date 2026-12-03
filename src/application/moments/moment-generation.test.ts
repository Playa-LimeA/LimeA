import assert from 'node:assert/strict';
import test from 'node:test';
import type { ModelDriver } from '../../harness/ports/model-driver.ts';
import type { WorldbookEntry } from '../../shared/contracts/character-library.ts';
import { generateMoment, type MomentGenerationInput } from './moment-generation.ts';

const lore = (id: string, trigger: string, content: string): WorldbookEntry => ({
  id,
  name: id,
  triggers: [trigger],
  permanent: false,
  linkedTriggers: [],
  content,
});
const actor = { name: '阿七' };
const source: MomentGenerationInput = {
  actor,
  action: 'comment',
  description: '修表匠',
  runtime: {
    fixedPrompts: ['喜欢钟表'],
    soul: '容易害羞',
    voiceExamples: '慢一点呀。',
    worldbook: [lore('station', '车站', '站台的旧钟'), lore('lake', '湖边', '未命中的世界书')],
  },
  memories: ['上回一起修过闹钟'],
  contextPosts: [{ author: actor, text: '今天换了一根发条' }],
  target: {
    author: { name: '小余' },
    text: '路过车站',
    mentions: [actor],
    replies: [{ id: 'thread', author: { name: '小柳' }, text: '晚点了吗？' }],
  },
  replyTo: 'thread',
};

function driver(
  output: string,
  observe: (prompt: string) => void = () => {},
  window = 32000,
): ModelDriver {
  return {
    contextWindow: window,
    async *stream(input) {
      assert.equal(input.allowToolCalls, false);
      assert.equal(input.contextSummary, true);
      assert.equal(input.messages.length, 1);
      observe(String(input.messages[0]?.content));
      yield { type: 'text-delta', delta: output };
      yield { type: 'finish', finishReason: 'stop' };
    },
  };
}
test('one tool-free request uses the selected card, its own memory, relevant lore and public reply', async () => {
  const order: string[] = [];
  const data = { ...source, unrelatedMemory: '另一个角色的私聊', apiKey: '密钥示例' };
  const result = await generateMoment({
    source: data,
    model: driver('{"publish":true,"text":"  我看过那座钟。 "}', (prompt) => {
      order.push('send');
      for (const text of [
        '修表匠',
        '喜欢钟表',
        '容易害羞',
        '慢一点呀',
        '站台的旧钟',
        '上回一起修过闹钟',
        '晚点了吗',
        '小柳',
        '今天换了一根发条',
      ]) {
        assert.ok(prompt.includes(text));
      }
      assert.doesNotMatch(prompt, /另一个角色的私聊|密钥示例|未命中的世界书/);
    }),
    signal: new AbortController().signal,
    beforeSend: async () => {
      order.push('validate');
    },
  });
  assert.deepEqual(order, ['validate', 'send']);
  assert.deepEqual(result, { outcome: 'publish', text: '我看过那座钟。' });
});

test('model decides posts, comments and even likes; only the scheduled action is accepted', async () => {
  const run = (action: MomentGenerationInput['action'], output: string) =>
    generateMoment({
      source: { ...source, action, replyTo: undefined },
      model: driver(output),
      signal: new AbortController().signal,
      beforeSend: async () => {},
    });
  assert.deepEqual(await run('like', '{"publish":true}'), { outcome: 'publish' });
  for (const action of ['post', 'comment', 'like'] as const)
    assert.deepEqual(await run(action, '{"publish":false}'), { outcome: 'skip' });
  await assert.rejects(
    generateMoment({
      source,
      model: driver('{"publish":false}'),
      signal: new AbortController().signal,
      beforeSend: async () => {},
    }),
    /moment-invalid-result/,
  );
  assert.deepEqual(await run('post', '{"publish":true,"text":"修好了。"}'), {
    outcome: 'publish',
    text: '修好了。',
  });
  for (const output of [
    '{"publish":true,"actor":"冒充用户"}',
    '{"publish":true,"text":" "}',
    '不是结构化结果',
  ])
    await assert.rejects(run('comment', output));
  await assert.rejects(run('like', '{"publish":true,"text":"附带评论"}'));
});

test('oversized cards fit a small model window, and stale work cannot send a model request', async () => {
  const large = {
    ...source,
    runtime: { ...source.runtime, fixedPrompts: ['喜欢钟表'.repeat(7000)] },
  };
  let sends = 0;
  const model = driver(
    '{"publish":true,"text":"我在这里。"}',
    (prompt) => {
      sends++;
      assert.ok(Buffer.byteLength(prompt) < 4096 * 0.8);
      assert.ok(prompt.includes('阿七'));
      assert.ok(prompt.includes('上回一起修过闹钟'));
    },
    4096,
  );
  const input = { source: large, model, signal: new AbortController().signal };
  await generateMoment({ ...input, beforeSend: async () => {} });
  await assert.rejects(
    generateMoment({
      ...input,
      beforeSend: async () => {
        throw new Error('stale');
      },
    }),
  );
  await assert.rejects(
    generateMoment({
      ...input,
      source: { ...large, replyTo: 'removed' },
      beforeSend: async () => {},
    }),
  );
  assert.equal(sends, 1);
});
