import assert from 'node:assert/strict';
import test from 'node:test';
import {
  checkWinner,
  estimateCalls,
  rankUndercover,
  scoreGame,
  undercoverCount,
} from './scoring.ts';

test('卧底人数按总人数决定', () => {
  assert.deepEqual([4, 5, 6, 8].map(undercoverCount), [1, 1, 2, 2]);
});

test('胜负按顺序判定，包括只剩 3 人和轮数上限', () => {
  const base = { undercover: ['u'], startCount: 5, roundsPlayed: 1 };
  assert.equal(checkWinner({ ...base, alive: ['a', 'b', 'c', 'd'] }), 'civilian');
  assert.equal(checkWinner({ ...base, alive: ['a', 'u'] }), 'undercover');
  assert.equal(checkWinner({ ...base, alive: ['a', 'b', 'u'] }), 'undercover');
  assert.equal(checkWinner({ ...base, alive: ['a', 'b', 'c', 'u'] }), null);
  assert.equal(
    checkWinner({ ...base, alive: ['a', 'b', 'c', 'u'], roundsPlayed: 6 }),
    'undercover',
  );
  assert.equal(
    checkWinner({
      undercover: ['u', 'v'],
      startCount: 6,
      roundsPlayed: 1,
      alive: ['a', 'b', 'u', 'v'],
    }),
    'undercover',
  );
});

test('计分：胜负分、存活加分、投中卧底', () => {
  const scores = scoreGame({
    seats: ['a', 'b', 'c', 'u'],
    undercover: ['u'],
    alive: ['a', 'b'],
    winner: 'civilian',
    votes: [
      { voter: 'a', target: 'c' },
      { voter: 'a', target: 'u' },
      { voter: 'b', target: 'u' },
      { voter: 'c', target: null },
    ],
  });
  assert.deepEqual(scores.a, { base: 3, survive: 0, hits: 1, total: 4 });
  assert.deepEqual(scores.c, { base: 1, survive: 0, hits: 0, total: 1 });
  assert.deepEqual(scores.u, { base: 0, survive: 0, hits: 0, total: 0 });
  const spyWin = scoreGame({
    seats: ['a', 'u'],
    undercover: ['u'],
    alive: ['a', 'u'],
    winner: 'undercover',
    votes: [],
  });
  assert.equal(spyWin.u?.total, 6);
});

test('排名同分依次比较获胜局数和投中次数，仍相同则并列', () => {
  const ranked = rankUndercover([
    { id: 'a', total: 6, wins: 1, hits: 2 },
    { id: 'b', total: 6, wins: 2, hits: 0 },
    { id: 'c', total: 6, wins: 1, hits: 2 },
    { id: 'd', total: 3, wins: 0, hits: 0 },
  ]);
  assert.deepEqual(
    ranked.map((item) => [item.id, item.place]),
    [
      ['b', 1],
      ['a', 2],
      ['c', 2],
      ['d', 4],
    ],
  );
});

test('用量估算', () => {
  assert.equal(estimateCalls(4, 1), 40);
  assert.equal(estimateCalls(7, 4), 370);
});
