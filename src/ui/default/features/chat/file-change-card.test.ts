import assert from 'node:assert/strict';
import test from 'node:test';
import type { ChatMessage, ChatMessagePart } from '../../../../shared/contracts/chat.ts';
import { fileChangeMutationRevision } from './use-file-change-card.ts';

function message(runId: string, extra: Partial<ChatMessage> = {}): ChatMessage {
  return {
    messageId: runId,
    sessionId: 'session',
    runId,
    sequence: 1,
    role: 'assistant',
    status: 'complete',
    revision: 1,
    preview: '',
    contentLength: 0,
    createdAt: 1,
    updatedAt: 1,
    content: '',
    parts: [],
    ...extra,
  };
}

function mutation(status: NonNullable<ChatMessagePart['tool']>['status']): ChatMessagePart {
  return {
    partId: 'call',
    kind: 'tool',
    ordinal: 0,
    text: '',
    state: status === 'running' ? 'streaming' : 'complete',
    startedAt: 1,
    endedAt: status === 'running' ? null : 2,
    tool: {
      executionId: 'execution',
      stepId: 'step',
      callId: 'call',
      name: 'Edit',
      status,
      inputText: '',
      startedAt: 1,
      finishedAt: status === 'running' ? null : 2,
    },
  };
}

test('每轮卡片的刷新依据相互独立，后续轮次和后台通知不覆盖前一轮', () => {
  const messages = [
    message('older', { parts: [mutation('succeeded')] }),
    message('latest', { parts: [mutation('running')] }),
    message('notification', { source: 'command-notification' }),
  ];
  const olderRevision = fileChangeMutationRevision(messages, 'older');
  const latestRevision = fileChangeMutationRevision(messages, 'latest');
  assert.notEqual(olderRevision, latestRevision);
  const updated = [
    messages[0],
    message('latest', { parts: [mutation('succeeded')] }),
    messages[2],
    message('next', { role: 'user' }),
  ];
  assert.equal(fileChangeMutationRevision(updated, 'older'), olderRevision);
  assert.equal(
    fileChangeMutationRevision(updated, 'latest'),
    fileChangeMutationRevision([updated[1]], 'latest'),
  );
});

test('文件卡片只在本轮写入工具终态变化时刷新，不随正文增量反复查询', () => {
  const running = [message('run', { status: 'partial', parts: [mutation('running')] })];
  const initial = fileChangeMutationRevision(running, 'run');
  assert.equal(initial, '[]');
  const completed = [message('run', { status: 'partial', parts: [mutation('succeeded')] })];
  const revision = fileChangeMutationRevision(completed, 'run');
  assert.notEqual(revision, initial);
  assert.equal(
    fileChangeMutationRevision(
      [message('run', { content: '继续流式输出', parts: [mutation('succeeded')] })],
      'run',
    ),
    revision,
  );
  assert.equal(fileChangeMutationRevision(completed, 'other-run'), '[]');
  assert.equal(fileChangeMutationRevision(completed), revision);
  assert.equal(fileChangeMutationRevision(completed, null), '[]');
  assert.notEqual(
    fileChangeMutationRevision([message('run', { parts: [mutation('unknown')] })], 'run'),
    revision,
  );
});
