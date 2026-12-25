import assert from 'node:assert/strict';
import test from 'node:test';
import { newTrip, openTrip, loadSlot, deleteSlot } from './journey-save.js';
import { computerChoice } from './card-match.js';
import { companies } from './card-ledger.js';
const route = Array.from({ length: 88 }, (_, id) => {
  const company = [...companies.values()].find((g) => g.number === id + 1);
  return {
    id,
    company,
    kind: company ? 'company' : id ? 'lot' : 'start',
    district: '区' + Math.floor(id / 20),
  };
});
function fresh(limit = 10, initial = 1800) {
  return {
    ...newTrip(['DeepSeek', 'Grok', 'Claude', 'Kimi'], limit, initial, 3, false),
    seed: 13575,
  };
}
function snapshot(trip) {
  const g = trip.game;
  return {
    driving: trip.driving,
    round: g.round,
    players: g.players,
    lots: g.lots,
    history: g.history,
    result: g.result,
    seats: [...g.contexts.values()].map((s) => [s.turn, s.effects, s.deferred, s.limited, s.inbox]),
    request: g.pending
      ? [
          g.pending.kind,
          g.pending.purpose,
          g.pending.card?.id,
          g.pending.options?.map((o) => [o.label, o.disabled]),
        ]
      : null,
  };
}
function reopen(trip) {
  const copy = openTrip(route, JSON.parse(JSON.stringify(trip.record)));
  assert.deepEqual(snapshot(copy), snapshot(trip));
  return copy;
}
test('重新打开推理、移动、装机和结算页，不重复产出或扣费', () => {
  const trip = openTrip(route, fresh(20, 3600));
  assert.equal(trip.start(false, true).purpose, 'mode');
  reopen(trip);
  assert.equal(trip.answer(2).purpose, 'steps');
  assert.equal(trip.answer(3).kind, 'move');
  const again = reopen(trip);
  again.answer();
  assert.equal(again.game.state.me.pos, 4);
  assert.equal(again.game.pending.card.company, 'NVIDIA');
  reopen(again);
  if (again.game.pending.options) again.answer(again.game.pending.options.length - 1);
  assert.equal(again.game.pending.kind, 'receipt');
  const end = reopen(again);
  end.answer();
  assert.equal(end.game.history.length, 1);
  assert.equal(end.game.index, 1);
});
test('电脑与手动共享重放逻辑，三档局长、跨席状态和结算名次一致', () => {
  for (const [n, limit] of [10, 20, 30].entries()) {
    const initial = [1800, 2400, 3600][n];
    let trip = openTrip(route, fresh(limit, initial));
    assert.ok(trip.game.players.every((p) => p.t === initial));
    let random = 53;
    const policy = () => (random = (Math.imul(random, 1664525) + 1013904223) >>> 0) / 4294967296;
    while (!trip.game.result) {
      const g = trip.game;
      if (!g.pending) trip.start(g.index !== 0, true);
      else trip.answer(computerChoice({ ...g.state, random: policy }, g.pending));
      if (trip.record.commands.length % 37 === 0) trip = reopen(trip);
    }
    assert.equal(trip.game.history.length, 4 * limit);
    const finished = reopen(trip);
    assert.throws(() => finished.start(false, false));
  }
});
test('接管只影响下一次行动，读档保持当前控制人', () => {
  const trip = openTrip(route, fresh());
  trip.record.auto = true;
  trip.start(true, true);
  trip.record.auto = false;
  const resumed = reopen(trip);
  assert.equal(resumed.driving, true);
  assert.equal(resumed.record.auto, false);
});
test('拒绝非法席位、无效配置、超长和越界指令及未启用选项', () => {
  for (const patch of [
    { version: 7 },
    { map: 'other' },
    { initial: 700 },
    { pace: 0 },
    { limit: 100 },
    { auto: 1 },
    { seed: -1 },
    { time: 0 },
    { names: ['DeepSeek', 'Grok', 'Claude', 'Claude'] },
    { names: ['unknown', 'Grok', 'Kimi', 'GPT'] },
    { commands: new Array(4097).fill(0) },
    { commands: [0] },
    { commands: [-2, 3] },
    { commands: [-1, -1] },
    { commands: [-2, 2, 3, 0, 0, 0, -2] },
  ])
    assert.throws(() => openTrip(route, { ...fresh(), ...patch }));
});
test('自动和手动档彼此独立，坏档隔离，存储不可用仍能游玩', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const db = new Map();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k) => db.get(k) ?? null,
      setItem: (k, v) => db.set(k, v),
      removeItem: (k) => db.delete(k),
    },
  });
  try {
    const trip = openTrip(route, fresh());
    assert.equal(trip.save(1), true);
    trip.start(false, true);
    assert.equal(trip.save(), true);
    assert.deepEqual(loadSlot(route, 1).record.commands, []);
    assert.deepEqual(loadSlot(route, 0).record.commands, [-2]);
    db.set([...db.keys()][0], '{');
    assert.ok(loadSlot(route, 1).error);
    assert.equal(deleteSlot(1), true);
    assert.equal(loadSlot(route, 1), null);
    assert.equal(loadSlot(route, 0).round, 1);
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get: () => {
        throw Error('unavailable');
      },
    });
    assert.equal(trip.save(), false);
    assert.ok(loadSlot(route, 0).error);
    assert.equal(trip.answer(2).purpose, 'steps');
  } finally {
    if (original) Object.defineProperty(globalThis, 'localStorage', original);
    else delete globalThis.localStorage;
  }
});
