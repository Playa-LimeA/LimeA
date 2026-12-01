import assert from 'node:assert/strict';
import test from 'node:test';
import type { ChatMessage, ChatMessagePart } from '../../../../shared/contracts/chat.ts';
import type { DeliveredSteer } from '../../../../shared/contracts/session-inputs.ts';
import { completedMessageActions } from './message-events.ts';
import { getStandardAnswerParts, groupStandardProcess } from './standard-process.ts';
import { conversationTurns } from './turn-navigation.ts';

function output(
  ordinal: number,
  text: string,
  overrides: Partial<ChatMessagePart> = {},
): ChatMessagePart {
  return {
    partId: `part-${ordinal}`,
    kind: 'text',
    ordinal,
    text,
    state: 'complete',
    startedAt: ordinal * 100,
    endedAt: ordinal * 100 + 40,
    ...overrides,
  };
}

function search(
  ordinal: number,
  state: 'started' | 'completed',
  id = 'search',
  attemptId = 'final',
): ChatMessagePart {
  return output(
    ordinal,
    JSON.stringify({
      observation: { type: 'activity', id, state },
      stepId: 'step',
      attemptId,
    }),
    { kind: 'search' },
  );
}

function completed(parts: ChatMessagePart[]): ChatMessage {
  return {
    messageId: 'assistant',
    sessionId: 'session',
    runId: 'run',
    sequence: 1,
    role: 'assistant',
    status: 'complete',
    revision: 1,
    preview: '',
    contentLength: 0,
    createdAt: 0,
    updatedAt: 1_000,
    content: '',
    parts,
    modelRequest: {
      runId: 'run',
      stepId: 'step',
      attemptId: 'final',
      attempt: 1,
      maxAttempts: 1,
      state: 'completed',
      category: null,
      statusCode: 200,
      stopReason: null,
      nextAttemptAt: null,
      revision: 1,
    },
  };
}

function steer(beforePartOrdinal: number): DeliveredSteer {
  return {
    inputId: 'steer',
    runId: 'run',
    content: '新的要求',
    sequence: 2,
    beforePartOrdinal,
    state: 'delivered',
    createdAt: 0,
  };
}

test('标准过程立即保留流式文字，连续工具共享分组，空文字不切分', () => {
  const text = output(0, '已经收到', { state: 'streaming', endedAt: null });
  const tool = output(1, '{}', { kind: 'tool' });
  const empty = output(2, ' ');
  const otherTool = output(3, '{}', { kind: 'tool' });
  assert.deepEqual(groupStandardProcess([text], [], false), [{ kind: 'part', part: text }]);
  const nodes = groupStandardProcess([text, tool, empty, otherTool], [], false);
  assert.equal(nodes.length, 2);
  const [first, activity] = nodes;
  assert.deepEqual(first, { kind: 'part', part: text });
  assert.deepEqual(activity, {
    kind: 'activity',
    key: tool.partId,
    parts: [tool, otherTool],
    closed: false,
  });
});

test('迟到的搜索结果回到原分组，同一调用标识不跨请求复用', () => {
  const first = search(0, 'started', 'id', 'previous');
  const separator = output(1, '查看结果');
  const second = search(2, 'started', 'id');
  const done = search(3, 'completed', 'id', 'previous');
  const duplicate = search(4, 'started', 'id', 'previous');
  const newInput = steer(2);
  const nodes = groupStandardProcess([first, separator, second, done, duplicate], [newInput], true);
  assert.deepEqual(nodes, [
    { kind: 'activity', key: first.partId, parts: [first, done], closed: true },
    { kind: 'part', part: separator },
    { kind: 'steer', steer: newInput },
    { kind: 'activity', key: second.partId, parts: [second], closed: true },
  ]);
});

test('完成后按最后请求选取多块正文，复制和轮次预览使用同一范围', () => {
  const prior = output(0, '上一轮请求文字', { attemptId: 'previous' });
  const preamble = output(1, '我先查资料', { attemptId: 'final' });
  const start = search(2, 'started');
  const first = output(3, '第一段答复', { attemptId: 'final' });
  const duplicate = search(4, 'started');
  const second = output(5, '第二段答复', { attemptId: 'final' });
  const done = search(6, 'completed');
  const message = completed([prior, preamble, start, first, duplicate, second, done]);
  const user: ChatMessage = { ...message, messageId: 'user', role: 'user', content: '问题' };
  assert.deepEqual(getStandardAnswerParts({ ...message, status: 'partial' }), []);
  assert.deepEqual(getStandardAnswerParts(message), [first, second]);
  assert.deepEqual(completedMessageActions(message, true), {
    content: '第一段答复\n\n第二段答复',
    completedAt: second.endedAt,
  });
  assert.equal(
    conversationTurns([user, message], true)[0]?.assistantPreview,
    '第一段答复\n第二段答复',
  );
  assert.deepEqual(getStandardAnswerParts({ ...message, steers: [steer(5)] }), [second]);
});

test('搜索晚于正文开始时保留原正文单元，结束后没有新正文时保留整次请求', () => {
  const first = output(1, '先开始的一段', { attemptId: 'final', endedAt: 250 });
  const start = search(2, 'started');
  const second = output(3, '续写的一段', { attemptId: 'final' });
  assert.deepEqual(getStandardAnswerParts(completed([first, start, second])), [first, second]);

  const earlyText = { ...first, endedAt: 120 };
  assert.deepEqual(getStandardAnswerParts(completed([earlyText, start, search(4, 'completed')])), [
    earlyText,
  ]);
});

test('缺少请求标识时保留本地工具后的全部正文和归属不明的搜索正文', () => {
  const prior = output(0, '先看文件');
  const tool = output(1, '{}', { kind: 'tool' });
  const first = output(2, '正文开头');
  const second = output(4, '正文结尾');
  const legacy = { ...completed([prior, tool, first, search(3, 'started'), second]) };
  delete legacy.modelRequest;
  assert.deepEqual(getStandardAnswerParts(legacy), [first, second]);
});
