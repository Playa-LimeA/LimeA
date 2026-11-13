import assert from 'node:assert/strict';
import test from 'node:test';
import type { ModelMessage } from 'ai';
import { finalizeModelContext, placeReferencesBeforeQuestion } from './prepare-model-context.ts';

const reference: ModelMessage = { role: 'user', content: '外部记忆资料：喜欢简短回答' };

test('外部记忆并入当前问题之前，问题仍是请求最后的用户内容', () => {
  const placed = placeReferencesBeforeQuestion(
    [
      { role: 'user', content: '旧问题' },
      { role: 'assistant', content: '旧回答' },
      { role: 'user', content: '现在的问题' },
    ],
    [reference],
  );
  assert.equal(placed.length, 3, '不新增消息');
  assert.deepEqual(placed[0], { role: 'user', content: '旧问题' }, '只改最近一条用户消息');
  assert.deepEqual(placed[2], {
    role: 'user',
    content: [
      { type: 'text', text: '外部记忆资料：喜欢简短回答' },
      { type: 'text', text: '现在的问题' },
    ],
  });
});

test('工具结果之后的步骤：参考并入此前的用户消息，不追加在工具结果之后', () => {
  const messages: ModelMessage[] = [
    {
      role: 'user',
      content: [
        { type: 'text', text: '看看这张图' },
        { type: 'image', image: 'data:image/png;base64,AA==' },
      ],
    },
    {
      role: 'assistant',
      content: [{ type: 'tool-call', toolCallId: 'c1', toolName: 'Read', input: {} }],
    },
    {
      role: 'tool',
      content: [
        {
          type: 'tool-result',
          toolCallId: 'c1',
          toolName: 'Read',
          output: { type: 'text', value: '结果' },
        },
      ],
    },
  ];
  const placed = placeReferencesBeforeQuestion(messages, [reference]);
  assert.equal(placed.at(-1)?.role, 'tool', '最后仍是工具结果');
  const first = placed[0] as Extract<ModelMessage, { role: 'user' }>;
  assert.ok(Array.isArray(first.content));
  assert.deepEqual(
    first.content.map((part) => part.type),
    ['text', 'text', 'image'],
  );
  assert.deepEqual(placed.slice(1), messages.slice(1));
  assert.deepEqual(placeReferencesBeforeQuestion(messages, []), messages, '无参考时原样返回');
});

test('最终请求不在末尾追加用户消息', async () => {
  const messages: ModelMessage[] = [{ role: 'user', content: '现在的问题' }];
  const prepared = await finalizeModelContext({
    prepare: async () => ({
      instructionSuffix: '',
      appendedMessages: [reference],
      receipt: { snapshotId: 's', omitted: [], details: {} },
    }),
    messages,
    instructions: '系统规则',
    profileInstruction: '',
    tools: [],
    language: 'zh-CN',
    skills: undefined,
    contextWindow: 64_000,
    outputReserve: 1_000,
    signal: new AbortController().signal,
  });
  assert.equal(prepared.messages.length, 1);
  assert.match(JSON.stringify(prepared.messages[0]), /外部记忆资料[\s\S]*现在的问题/);
});
