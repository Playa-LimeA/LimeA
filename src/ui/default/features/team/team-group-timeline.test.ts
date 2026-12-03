import assert from 'node:assert/strict';
import test from 'node:test';
import type { TeamGroupMessage, TeamGroupReply } from '../../../../shared/contracts/team-group.ts';
import { teamGroupTimeline } from './team-group-timeline.ts';

function reply(id: string, publishedSequence: number | null, attempt = 1): TeamGroupReply {
  return {
    id,
    characterId: id,
    authorName: id,
    status: publishedSequence === null ? 'failed' : 'completed',
    attempt,
    text: id,
    publishedSequence,
    publishedAt: publishedSequence,
    errorCode: null,
    retryable: false,
  };
}

function message(id: string, sequence: number, replies: TeamGroupReply[] = []): TeamGroupMessage {
  return { id, sequence, replies, text: id, createdAt: sequence, replyToId: null };
}

function ids(messages: TeamGroupMessage[]) {
  return teamGroupTimeline(messages).map((item) =>
    item.kind === 'message' ? item.message.id : item.reply.id,
  );
}

test('旧回复失败后新一轮问答，补发仍在旧问题原槽，多槽补发不互相挪位', () => {
  const messages = [
    message('旧问题', 1, [reply('补发甲', 8, 2), reply('原回复乙', 3), reply('补发丙', 9, 2)]),
    message('引导', 2),
    message('新问题', 4, [reply('新回复', 5)]),
    message('普通消息', 6),
  ];
  assert.deepEqual(ids(messages), [
    '旧问题',
    '补发甲',
    '引导',
    '原回复乙',
    '补发丙',
    '新问题',
    '新回复',
    '普通消息',
  ]);
});

test('后续只有无收件人消息，补发也留在原问题下', () => {
  assert.deepEqual(ids([message('旧问题', 1, [reply('补发', 4, 2)]), message('新消息', 2)]), [
    '旧问题',
    '补发',
    '新消息',
  ]);
});

test('首次回复仍按发布序号穿插引导，隐藏尚未认领的槽', () => {
  const queued = { ...reply('排队', null, 0), status: 'queued' as const };
  assert.deepEqual(
    ids([
      message('问题', 1, [reply('甲', 3), reply('乙', 5), queued]),
      message('引导一', 2),
      message('引导二', 4),
    ]),
    ['问题', '引导一', '甲', '引导二', '乙'],
  );
});
