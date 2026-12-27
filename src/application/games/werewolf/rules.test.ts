import assert from 'node:assert/strict';
import test from 'node:test';
import type { WerewolfDecision } from '../../../shared/contracts/game-center.ts';
import { actors, deal, play, turnFor, type State } from './rules.ts';
import { perspective, plan } from './perspective.ts';

const select = (target: number) => ({ kind: 'select' as const, target });
const skip = { kind: 'skip' } as const;
const next = { kind: 'next' } as const;
function act(s: State, seat: number, choice: WerewolfDecision) {
  const result = play(s, seat, s.turnId, choice);
  assert.ok(result);
  return result;
}
function night() {
  const s = deal(6, 0);
  s.roles = ['wolf', 'wolf', 'seer', 'witch', 'villager', 'villager'];
  return act(s, 1, next);
}
function attacked(victim: number) {
  return act(act(act(night(), 2, select(5)), 1, select(victim)), 3, select(2));
}
const seats = Array.from({ length: 6 }, (_, position) => ({
  seatId: String(position + 1),
  position,
  kind: 'character' as const,
  displayName: '玩家' + (position + 1),
}));

test('狼人视角、查验与用药互相隔离，死亡按座号公布，不透露死因', () => {
  const start = night();
  assert.equal(play(start, 1, start.turnId, select(6)), null);
  assert.equal(play(start, 2, start.turnId, select(1)), null);
  const s = attacked(6);
  assert.equal(turnFor(s, 4)?.save, 6);
  const wolf = perspective(s, seats, 1);
  assert.deepEqual(
    wolf.seats.map((p) => p.role),
    ['wolf', 'wolf', null, null, null, null],
  );
  assert.deepEqual(
    wolf.clues.map((c) => c.kind),
    ['proposal', 'hunt'],
  );
  assert.deepEqual(perspective(s, seats, 3).clues, [{ day: 1, kind: 'wolf', target: 2 }]);
  assert.deepEqual(perspective(s, seats, 4).clues, [{ day: 1, kind: 'attacked', target: 6 }]);
  const villager = perspective(s, seats, 5);
  assert.equal(villager.turn, null);
  assert.deepEqual(villager.clues, []);
  assert.equal(villager.potions, null);
  const a = act(s, 4, select(5));
  assert.deepEqual(a.log, [{ kind: 'dawn', day: 1, seats: [5, 6] }]);
  assert.equal(a.winner, 'wolves');
  assert.deepEqual(
    perspective(a, seats, 5).seats.map((p) => p.role),
    s.roles,
  );
  const b = act(s, 4, select(2));
  assert.equal(b.winner, null);
  assert.equal(b.poison, false);
  assert.equal(b.cure, true);
  const speaking = act(act(act(b, 4, skip), 5, skip), 1, skip);
  const { prompt } = plan(perspective(speaking, seats, 3), 3);
  assert.match(prompt, /查验为狼人/);
  assert.doesNotMatch(prompt, /狼队袭击|遭袭者|你毒了/);
});

function toVote() {
  let s = act(attacked(4), 4, { kind: 'save' });
  assert.equal(s.cure, false);
  assert.deepEqual(s.log[0], { kind: 'dawn', day: 1, seats: [] });
  assert.equal(s.pending[2], 1);
  while (s.phase === 'speech') s = act(s, s.pending[0]!, skip);
  return s;
}

test('同一暗投阶段号可并发投票，拒绝自投、重复、过期和越权重投，第二次平票无人出局', () => {
  let s = toVote();
  const id = s.turnId;
  assert.equal(play(s, 1, id, select(1)), null);
  s = act(s, 1, select(2));
  assert.equal(play(s, 1, id, skip), null);
  assert.equal(s.turnId, id);
  assert.ok(!JSON.stringify(perspective(s, seats, 2)).includes('ballots'));
  assert.equal(
    s.log.some((e) => e.kind === 'vote'),
    false,
  );
  s = act(s, 2, select(1));
  for (const seat of [3, 4, 5, 6]) s = act(s, seat, skip);
  assert.equal(s.phase, 'defense');
  assert.equal(play(s, 1, id, skip), null);
  s = act(act(s, 1, skip), 2, skip);
  assert.deepEqual(s.pending, [3, 4, 5, 6]);
  assert.equal(play(s, 2, s.turnId, select(1)), null);
  assert.equal(play(s, 3, s.turnId, select(4)), null);
  s = act(act(s, 4, select(2)), 3, select(1));
  s = act(act(s, 6, skip), 5, skip);
  assert.equal(s.phase, 'dusk');
  assert.equal(s.alive.length, 6);
  s = act(act(act(act(s, 1, next), 2, select(4)), 1, select(4)), 3, select(1));
  assert.equal(s.day, 2);
  assert.equal(turnFor(s, 4)?.save, null);
  assert.equal(
    s.clues[4]!.some((c) => c.day === 2),
    false,
  );
});

test('全员平票直接结束白天，第二夜有解药也不能自救', () => {
  let s = toVote();
  s.cure = true;
  for (const n of s.alive) s = act(s, n, select((n % 6) + 1));
  assert.equal(s.phase, 'dusk');
  s = act(act(act(act(s, 1, next), 2, select(4)), 1, select(4)), 3, select(1));
  assert.equal(play(s, 4, s.turnId, { kind: 'save' }), null);
  assert.equal(act(s, 4, skip).alive.includes(4), false);
});

test('不同人数与随机身份均能走到终局，狼清零及人数追平分别判胜', () => {
  const winners = new Set();
  for (let i = 0; i < 100; i++) {
    let s = deal(6 + (i % 3), i);
    for (let step = 0; step < 120 && !s.winner; step++) {
      const seat = actors(s)[0]!;
      const turn = turnFor(s, seat)!;
      if (turn.kind === 'ready' || turn.kind === 'dusk') s = act(s, seat, next);
      else if (turn.kind === 'potion') s = act(s, seat, turn.save ? { kind: 'save' } : skip);
      else if (turn.targets.length) s = act(s, seat, select(turn.targets[0]!));
      else s = act(s, seat, skip);
    }
    assert.equal(s.phase, 'over');
    winners.add(s.winner);
    assert.equal(actors(s).length, 0);
  }
  assert.deepEqual(winners, new Set(['wolves', 'village']));
});
