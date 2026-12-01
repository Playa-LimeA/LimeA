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
  publishedSequence: 1,
  publishedAt: 1,
  errorCode: null,
  retryable: false,
  ...patch,
});
const room = (...replies: TeamGroupReply[]): TeamGroupMessage[] => [
  { id: 'q', sequence: 0, text: '问', createdAt: 1, replyToId: null, replies },
];
const empty = (): GroupReaderRecord => ({ roomId: null, seen: new Set() });

test('进入群聊时已有的回复不朗读，之后发布的回复按顺序朗读一次', () => {
  const initial = collectGroupReads(empty(), 'room:1', room(reply('1')));
  let { record, reads } = initial;
  assert.equal(initial.stop, false);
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

test('切换群聊或离开视图停止旧音频并重建基线，离开期间发布的回复返回后不补读', () => {
  const loading = collectGroupReads(empty(), 'room:1', undefined);
  assert.equal(loading.record.roomId, null);
  assert.equal(loading.stop, false);

  const first = collectGroupReads(loading.record, 'room:1', room(reply('1')));
  const switched = collectGroupReads(first.record, 'room:2', room(reply('9')));
  assert.equal(switched.stop, true);
  assert.deepEqual(switched.reads, []);
  assert.equal(switched.record.roomId, 'room:2');

  // 切走模式时 messages 变为 undefined，应立即返回 stop 并清空房间基线。
  const hidden = collectGroupReads(first.record, 'room:1', undefined);
  assert.equal(hidden.stop, true);
  assert.equal(hidden.record.roomId, null);

  // 离开期间群里发布了 reply('2')，切回后首次拿到房间快照只记入基线，不补读。
  const returned = collectGroupReads(hidden.record, 'room:1', room(reply('1'), reply('2')));
  assert.equal(returned.stop, false);
  assert.deepEqual(returned.reads, []);

  // 返回之后新发布的 reply('3') 正常朗读。
  const afterReturn = collectGroupReads(
    returned.record,
    'room:1',
    room(reply('1'), reply('2'), reply('3')),
  );
  assert.deepEqual(
    afterReturn.reads.map((r) => r.messageId),
    ['m-3'],
  );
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
