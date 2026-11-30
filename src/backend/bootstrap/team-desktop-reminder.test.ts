import assert from 'node:assert/strict';
import test from 'node:test';
import { teamDirectSessionId } from '../../application/conversations/team-direct-session.ts';
import type { MessageRecord, RunRecord } from '../../application/ports/conversation-store.ts';
import type { ChatMessagePart } from '../../shared/contracts/chat.ts';
import type { TeamDesktopReminder } from '../../shared/contracts/team-desktop-reminder.ts';
import { teamScheduleInputId } from '../../shared/contracts/team-notice.ts';
import { publishTeamDesktopReminder } from './team-desktop-reminder.ts';

const sessionId = teamDirectSessionId('member');
const event = {
  type: 'run-finished',
  status: 'completed',
  sessionId,
  runId: 'run',
  messageId: 'output',
} as const;
const run: RunRecord = {
  runId: event.runId,
  sessionId,
  requestKey: 'queued',
  inputMessageId: teamScheduleInputId('plan:slot'),
  outputMessageId: event.messageId,
  status: 'completed',
  modelRef: 'model',
  startedAt: 1,
  finishedAt: 2,
  errorCode: null,
};
const message: MessageRecord = {
  messageId: event.messageId,
  runId: event.runId,
  sessionId,
  role: 'assistant',
  status: 'complete',
  sequence: 1,
  revision: 2,
  content: '旧格式保存的提醒',
  preview: '',
  contentLength: 8,
  parts: [],
  createdAt: 1,
  updatedAt: 2,
};
const character = { characterId: 'member', name: '小林', revision: 1, soul: '', worldbook: [] };
const store = {
  getRun: async () => run,
  getMessage: async () => message,
  getRunCharacter: async () => character,
};

function part(kind: ChatMessagePart['kind'], text: string): ChatMessagePart {
  return { kind, text, partId: kind, ordinal: 0, state: 'complete', startedAt: 1, endedAt: 2 };
}

test('成功持久化的定时回复从本轮角色快照和最终正文生成一行预览，兼容旧消息', async () => {
  const replies: TeamDesktopReminder[] = [];
  const send = (value: TeamDesktopReminder) => replies.push(value);
  await publishTeamDesktopReminder(
    event,
    {
      ...store,
      getMessage: async () => ({
        ...message,
        parts: [
          part('reasoning', '内部分析'),
          { ...part('text', '上一尝试的文本'), recoveryExcluded: true },
          part('tool', '工具参数'),
          part('text', '  该出发了\n\n今天提前五分钟  '),
        ],
      }),
    },
    send,
  );
  await publishTeamDesktopReminder(event, store, send);
  assert.deepEqual(replies[0], {
    sessionId: event.sessionId,
    messageId: event.messageId,
    characterId: 'member',
    characterName: '小林',
    preview: '该出发了 今天提前五分钟',
  });
  assert.equal(replies[1]?.preview, message.content);
});

test('工具调用前的过渡语不作为预览，取最后一段可见正文', async () => {
  const replies: TeamDesktopReminder[] = [];
  await publishTeamDesktopReminder(
    event,
    {
      ...store,
      getMessage: async () => ({
        ...message,
        parts: [
          part('text', '我先查一下'),
          part('tool', '工具参数'),
          part('text', '查到了，会议改到三点'),
          { ...part('text', '被排除的尝试'), recoveryExcluded: true },
        ],
      }),
    },
    (value) => replies.push(value),
  );
  assert.equal(replies[0]?.preview, '查到了，会议改到三点');
});

test('非成功的定时回复、普通私聊、回执与失配身份均不会发出提醒', async () => {
  const sent: TeamDesktopReminder[] = [];
  const send = (value: TeamDesktopReminder) => sent.push(value);
  let reads = 0;
  const unread = {
    ...store,
    getRun: async () => {
      reads++;
      return run;
    },
  };
  await publishTeamDesktopReminder({ ...event, status: 'cancelled' }, unread, send);
  await publishTeamDesktopReminder({ ...event, status: 'failed' }, unread, send);
  await publishTeamDesktopReminder({ ...event, sessionId: 'work' }, unread, send);
  assert.equal(reads, 0);
  for (const patch of [
    { inputMessageId: 'user-message' },
    { status: 'running' as const },
    { outputMessageId: 'other' },
  ]) {
    await publishTeamDesktopReminder(
      event,
      { ...store, getRun: async () => ({ ...run, ...patch }) },
      send,
    );
  }
  for (const patch of [
    { teamReceiptOnly: true as const },
    { runId: 'other' },
    { role: 'user' as const },
    { status: 'interrupted' as const },
    { parts: [part('reasoning', '内部分析')] },
    { content: '  ' },
  ]) {
    await publishTeamDesktopReminder(
      event,
      { ...store, getMessage: async () => ({ ...message, ...patch }) },
      send,
    );
  }
  await publishTeamDesktopReminder(
    event,
    { ...store, getRunCharacter: async () => ({ ...character, characterId: 'other' }) },
    send,
  );
  assert.deepEqual(sent, []);
});

test('读取与发送错误只记分类，不把失败或私聊正文传回运行结束调用方', async (t) => {
  const warning = t.mock.method(console, 'warn', () => {});
  const fail = () => {
    throw new Error('敏感正文');
  };
  await publishTeamDesktopReminder(event, { ...store, getRunCharacter: fail }, fail);
  await publishTeamDesktopReminder(event, store, fail);
  assert.deepEqual(
    warning.mock.calls.map((call) => call.arguments),
    [
      ['[LimeA] team-desktop-reminder', 'reminder-read-failed'],
      ['[LimeA] team-desktop-reminder', 'reminder-send-failed'],
    ],
  );
});
