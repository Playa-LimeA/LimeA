import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computerChoice,
  createMatch,
  drawSeats,
  roles,
  standings,
  strategyLabel,
} from './card-match.js';
import { callFee, cards, companies, grant } from './card-ledger.js';
const route = Array.from({ length: 88 }, (_, id) => {
  const company = [...companies.values()].find((c) => c.number === id + 1);
  return {
    id,
    company,
    district: '街区' + Math.floor(id / 20),
    kind: company ? 'company' : id ? 'lot' : 'start',
  };
});
function seeded(seed) {
  return () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
}
function finish(m) {
  let e = m.start(true);
  for (let i = 0; e; i++) {
    assert.ok(i < 25);
    const choice = computerChoice(m.state, e);
    if (e.options) assert.ok(e.options[choice] && !e.options[choice].disabled);
    e = m.answer(e, choice);
  }
}
test('12 个主角各打一局，电脑和玩家共用 120 个席次，最后一席之后锁定', () => {
  for (const [i, g] of roles.entries()) {
    const random = seeded(i + 11);
    const m = createMatch(route, drawSeats(g.avatar, random), random);
    assert.equal(m.players[0].name, g.avatar);
    assert.equal(new Set(m.players.map((p) => p.name)).size, 4);
    assert.ok(m.players.every((p) => p.t === 2400 && p.pos === 0 && !p.gear.length));
    for (let j = 0; j < 120; j++) {
      assert.equal(m.result, null);
      assert.equal(m.round, Math.floor(j / 4) + 1);
      assert.equal(m.index, j % 4);
      finish(m);
      assert.ok(m.players.every((p) => p.t >= 0 && p.t <= 10000 && p.gear.length <= 2));
      assert.ok(m.lots.every((t) => t.level <= 3 && (!t.level || m.players.includes(t.owner))));
    }
    assert.equal(m.result.length, 4);
    for (const p of m.players) assert.equal(m.contexts.get(p).turn, 30);
    assert.equal(m.history.length, 120);
    m.start();
    m.answer(undefined, 1);
    assert.equal(m.history.length, 120);
  }
});
test('每个电脑都能按完整决策选择公司卡、建站、装机', () => {
  const seen = [new Set(), new Set(), new Set(), new Set()];
  for (let i = 0; i < 8; i++) {
    const random = seeded(182 + i);
    const m = createMatch(route, drawSeats('Claude', random), random);
    while (!m.result) finish(m);
    for (const a of m.history)
      for (const k of ['card', 'builds', 'install']) if (a[k]) seen[a.seat].add(k);
  }
  for (const set of seen) assert.equal(set.size, 3);
});
test('个人限流和封禁各占一个席次，重复答复不越过下一席', () => {
  const m = createMatch(route, drawSeats('GPT'));
  m.state.limited = true;
  m.state.me.t = 0;
  finish(m);
  assert.equal(m.players[0].t, 800);
  grant(m.state, 'C47-08');
  finish(m);
  assert.equal(m.index, 2);
  assert.equal(m.players[1].pos, 0);
  assert.equal(m.players[1].t, 2600);
  const event = m.start();
  const next = m.answer(event);
  assert.equal(m.answer(event), next ?? undefined);
  assert.equal(m.players[3].pos, 0);
});
test('代付在付款人扣次数，版税在收款人结算，各自效果独立', () => {
  const m = createMatch(route, drawSeats('GPT'));
  const [visitor, owner] = m.players;
  const recipient = m.contexts.get(owner);
  const t = m.lots[0];
  t.owner = owner;
  t.level = 2;
  grant(m.state, 'C26-01');
  grant(recipient, 'C82-02');
  assert.deepEqual(callFee(m.state, visitor, t), {
    tile: t.id,
    owner: owner.name,
    paid: 0,
    received: 700,
  });
  assert.equal(visitor.t, 2400);
  assert.equal(owner.t, 3100);
  assert.equal(m.state.effects.size, 0);
  assert.equal(recipient.effects.size, 0);
});
test('调用费收条使用扣款和入账实际值，只出现在付款的席次', () => {
  const m = createMatch(route, ['Doubao', 'Grok', 'GPT', 'Claude'], () => 0);
  const [visitor, owner] = m.players;
  const lot = m.lots[0];
  lot.owner = owner;
  lot.level = 3;
  visitor.t = 50;
  owner.t = 9990;
  const move = m.start();
  assert.equal(m.answer(move), null);
  assert.deepEqual(m.history[0].transfer, { tile: 1, owner: 'Grok', paid: 250, received: 10 });
  assert.equal(visitor.t, 0);
  assert.equal(owner.t, 10000);
  for (let i = 0; i < 4; i++) finish(m);
  assert.equal(m.history[1].transfer, undefined);
  assert.equal(m.history[4].transfer, undefined);
});
test('常驻算力优先，余额破同分，完全相同并列，临时产出不计入', () => {
  const m = createMatch(route, drawSeats('DeepSeek'));
  const [a, b, c, d] = m.players;
  a.t = 9999;
  b.gear.push(cards.get('C36-01'));
  c.gear.push(cards.get('C36-01'));
  d.gear.push(cards.get('C36-01'));
  d.t--;
  grant(m.state, 'C05-07');
  assert.deepEqual(
    standings(m.state, m.players).map((p) => [p.seat, p.rank]),
    [
      [1, 1],
      [2, 1],
      [3, 3],
      [0, 4],
    ],
  );
});

test('电脑用角色偏好决定推理投入，不能选被禁用的动作', () => {
  const m = createMatch(route, ['DeepSeek', 'Claude', 'GLM', 'Grok'], () => 0.5);
  const e = { purpose: 'mode', options: ['normal', 'think', 'deep'].map((value) => ({ value })) };
  const choose = (i) => computerChoice(m.contexts.get(m.players[i]), e);
  assert.equal(choose(1), 0);
  assert.equal(choose(2), 2);
  e.options[2].disabled = true;
  assert.equal(choose(2), 1);
  assert.equal(new Set(roles.map((r) => strategyLabel(r.avatar))).size, 12);
});
