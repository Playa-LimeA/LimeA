import assert from 'node:assert/strict';
import test from 'node:test';
import type { ChatMessage, ChatMessagePart } from './contracts/chat.ts';
import type { ModelAttemptSummary } from './contracts/model-attempts.ts';
import {
  currentContextUsage,
  contextUsageBreakdown,
  estimateContextTokens,
  findContextUsagePoint,
  type ContextUsagePoint,
} from './context-usage.ts';

const part = (text: string, startedAt: number, endedAt: number | null): ChatMessagePart => ({
  partId: `${startedAt}`,
  kind: 'text',
  ordinal: 0,
  text,
  state: endedAt === null ? 'streaming' : 'complete',
  startedAt,
  endedAt,
});

test('切换模型时只取同模型成功的用量', () => {
  const attempt = (modelId: string, status: string, input: number | null) =>
    ({
      modelId,
      status,
      finishedAt: 42,
      usage: { inputTokens: input, outputTokens: 10 },
    }) as unknown as ModelAttemptSummary;
  const attempts = [
    attempt('model-a', 'succeeded', 100),
    attempt('model-b', 'succeeded', 500),
    attempt('model-a', 'failed', 999),
    attempt('model-a', 'succeeded', null),
  ];
  assert.equal(findContextUsagePoint('run', 'model-a', attempts)?.input, 100);
  assert.equal(findContextUsagePoint('run', 'model-b', attempts)?.input, 500);
  assert.equal(findContextUsagePoint('run', 'model-c', attempts), null);
});

const message = (
  role: 'user' | 'assistant',
  runId: string,
  content: string,
  parts: ChatMessagePart[] = [],
): ChatMessage => ({
  messageId: `${runId}-${role}`,
  sessionId: 'session',
  runId,
  sequence: 1,
  role,
  status: 'complete',
  revision: 1,
  preview: content,
  contentLength: content.length,
  content,
  parts,
  createdAt: 1,
  updatedAt: 1,
});

const base: ContextUsagePoint = {
  runId: 'old',
  modelId: 'model-a',
  input: 8000,
  output: 200,
  finishedAt: 10,
};

test('上下文估算沿用中文和代理对的字符口径', () => {
  assert.equal(estimateContextTokens('你好abc🙂'), 3);
  assert.equal(estimateContextTokens(''), 0);
  assert.equal(estimateContextTokens('abc'), 1);
});

test('分类按实测输入校准，输出和新增内容计入消息', () => {
  const point = {
    ...base,
    input: 100,
    output: 20,
    breakdown: { messages: 50, tools: 30, system: 15, skills: 5 },
  };
  const values = contextUsageBreakdown(point, 130);
  assert.deepEqual(
    values.map((entry) => entry.key),
    ['messages', 'tools', 'system', 'skills'],
  );
  assert.ok(Math.abs(values[0]!.percentage - (80 / 130) * 100) < 1e-10);
  assert.ok(Math.abs(values.reduce((sum, item) => sum + item.percentage, 0) - 100) < 1e-10);
  assert.deepEqual(contextUsageBreakdown(base, 8200), []);
});

test('生成中从上次实际值估算本轮输入与增量，结束后显示实测值', () => {
  const user = message('user', 'new', '新问题');
  const short = message('assistant', 'new', '你好', [part('你好', 20, null)]);
  const long = message('assistant', 'new', '你好'.repeat(20), [part('你好'.repeat(20), 20, null)]);
  const before = currentContextUsage({
    base,
    activeRunId: 'new',
    running: true,
    messages: [user, short],
  });
  const after = currentContextUsage({
    base,
    activeRunId: 'new',
    running: true,
    messages: [user, long],
  });
  assert.equal(before.estimated, true);
  assert.ok(before.used > 8200);
  assert.ok(after.used > before.used);
  const measured = currentContextUsage({
    base: { ...base, runId: 'new', input: 8100, output: 300 },
    activeRunId: 'new',
    running: false,
    messages: [user, long],
  });
  assert.deepEqual(measured, { used: 8400, estimated: false });
});

test('同轮后续步骤以新实测值为基线，不重复计算已结束的内容', () => {
  const user = message('user', 'run', '用户问题');
  const assistant = message('assistant', 'run', '', [
    part('旧内容'.repeat(100), 1, 10),
    part('新内容', 11, null),
  ]);
  const point = { ...base, runId: 'run', finishedAt: 10 };
  const actual = currentContextUsage({
    base: point,
    activeRunId: 'run',
    running: true,
    messages: [user, assistant],
  });
  assert.equal(actual.used, 8200 + estimateContextTokens(['新内容']));
  assert.equal(actual.estimated, true);
  const onlyFinished = message('assistant', 'run', '', [part('已结束', 1, 10)]);
  assert.deepEqual(
    currentContextUsage({
      base: point,
      activeRunId: 'run',
      running: true,
      messages: [user, onlyFinished],
    }),
    { used: 8200, estimated: false },
  );
  assert.deepEqual(
    currentContextUsage({
      base: { ...point, finishedAt: null },
      activeRunId: 'run',
      running: true,
      messages: [user, assistant],
    }),
    { used: 8200, estimated: false },
  );
});
