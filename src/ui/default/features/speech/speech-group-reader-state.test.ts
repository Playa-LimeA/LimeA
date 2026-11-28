import assert from 'node:assert/strict';
import test from 'node:test';
import type { TeamGroupMessage, TeamGroupReply } from '../../../../shared/contracts/team-group.ts';
import { collectGroupReads, type GroupReaderRecord } from './speech-group-reader-state.ts';

const reply = (id: string, patch: Partial<TeamGroupReply> = {}): TeamGroupReply => ({
  id,
  characterId: 'a',
  authorName: 'A',
  status: 'completed',
  attempt: 1,
  text: `回复${id}`,
  sessionId: `s-${id}`,
  messageId: `m-${id}`,
  publishedAt: 1,
  errorCode: null,
  retryable: false,
  ...patch,
});
const room = (...replies: TeamGroupReply[]): TeamGroupMessage[] => [
  { id: 'q', text: '问', createdAt: 1, replyToId: null, replies },
];
const empty = (): GroupReaderRecord => ({ roomId: null, seen: new Set() });

test('进入群聊时已有的回复不朗读，之后发布的回复按顺序朗读一次', () => {
  let { record, reads } = collectGroupReads(empty(), 'room:1', room(reply('1')));
  assert.deepEqual(reads, []);
  ({ record, reads } = collectGroupReads(
    record,
    'room:1',
    room(reply('1'), reply('2', { status: 'running', text: null }), reply('3')),
  ));
  assert.deepEqual(
    reads.map((r) => r.messageId),
    ['m-3'],
  );
  ({ record, reads } = collectGroupReads(
    record,
    'room:1',
    room(reply('1'), reply('2'), reply('3')),
  ));
  assert.deepEqual(
    reads.map((r) => r.messageId),
    ['m-2'],
  );
  ({ reads } = collectGroupReads(record, 'room:1', room(reply('1'), reply('2'), reply('3'))));
  assert.deepEqual(reads, []);
});

test('切换群聊重新建立基线，房间未加载时不记录', () => {
  const loading = collectGroupReads(empty(), 'room:1', undefined);
  assert.equal(loading.record.roomId, null);
  const first = collectGroupReads(loading.record, 'room:1', room(reply('1')));
  const switched = collectGroupReads(first.record, 'room:2', room(reply('9')));
  assert.deepEqual(switched.reads, []);
  assert.equal(switched.record.roomId, 'room:2');
});

test('没有后台引用或文字为空的回复不朗读', () => {
  const base = collectGroupReads(empty(), 'room:1', room());
  const { reads } = collectGroupReads(
    base.record,
    'room:1',
    room(reply('1', { messageId: undefined }), reply('2', { text: '  ' })),
  );
  assert.deepEqual(reads, []);
});
