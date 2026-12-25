import test from 'node:test';
import assert from 'node:assert/strict';
import { createCardRun } from './card-run.js';
import { cards, companies, power } from './card-ledger.js';
const route = Array.from({ length: 88 }, (_, id) => {
  const company = [...companies.values()].find((c) => c.number === id + 1);
  return {
    id,
    district: '区' + Math.floor(id / 20),
    company,
    kind: company ? 'company' : id ? 'lot' : 'start',
  };
});
const run = (index = 0, name = 'DeepSeek') => createCardRun(route, name, () => (index + 0.1) / 10);
function finish(r, last = false) {
  for (let i = 0; r.pending; i++) {
    assert.ok(i < 15, '未正常结束');
    const event = r.pending;
    const index = event.options?.[last ? 'findLastIndex' : 'findIndex']((o) => !o.disabled);
    if (event.options) assert.ok(index >= 0);
    r.answer(event, index);
  }
}
test('15 家公司，150 张卡逐张进入结算并跑过后续回合', () => {
  assert.equal(cards.size, 150);
  for (const g of companies.values()) {
    assert.equal(g.items.length, 10);
    for (const [i, c] of g.items.entries())
      for (const last of [true, false]) {
        const r = run(i, g.avatar === 'DeepSeek' ? 'GPT' : 'DeepSeek');
        const s = r.state;
        if (last) {
          s.lots[0].owner = s.me;
          s.lots[0].level = 1;
          s.lots[1].owner = s.me;
          s.lots[1].level = 2;
          s.me.gear.push(cards.get('C20-01'));
        }
        const evt = r.start({ company: g.key });
        assert.equal(evt.card.id, c.id);
        finish(r, last);
        for (let n = 0; n < 4; n++) {
          r.start({ choose: n === 1 });
          finish(r, last);
        }
        assert.ok(s.me.t >= 0 && s.me.t <= 10000 && s.me.gear.length <= 2);
        assert.equal(s.turn, 5);
      }
  }
});
test('深度思考指定四步到达 NVIDIA，装机下回合产出，重复答复不重复扣费', () => {
  const r = run();
  r.answer(r.start({ choose: true }), 2);
  const move = r.answer(r.pending, 3);
  assert.equal(move.count, 4);
  const quote = r.answer(move);
  assert.equal(quote.card.id, 'C05-01');
  const receipt = r.answer(quote, 0);
  assert.equal(r.state.me.t, 900);
  assert.equal(r.answer(quote, 1), receipt);
  assert.equal(power(r.state), 400);
  finish(r);
  r.start({ company: 'xAI' });
  assert.equal(r.state.me.t, 1720);
});
test('主场三张负面也必须选一张，不能中途重开或重入', () => {
  const r = createCardRun(
    route,
    'DeepSeek',
    (() => {
      const draws = [0.51, 0.57, 0.63];
      return () => draws.shift() ?? 0;
    })(),
  );
  const hand = r.start({ company: 'DeepSeek' });
  assert.deepEqual(
    hand.hand.map((c) => c.type),
    ['负面', '负面', '负面'],
  );
  assert.equal(new Set(hand.hand).size, 3);
  assert.equal(r.start(), hand);
  assert.equal(r.answer(hand, -1), hand);
  r.answer(hand, 2);
  assert.equal(r.state.me.t, 2540);
  finish(r);
  assert.equal(r.state.turn, 1);
});
test('封禁和限流先于直达，雷霆大思考持续三轮，退出重建清零', () => {
  const r = run(7);
  r.start({ company: 'Anthropic' });
  finish(r);
  assert.equal(r.start({ company: 'Zhipu' }), undefined);
  assert.equal(r.state.me.pos, 46);
  assert.equal(r.state.me.t, 2800);
  r.start({ company: 'Zhipu' });
  finish(r);
  for (let i = 0; i < 3; i++) {
    r.start({ company: 'Xiaomi' });
    finish(r);
    assert.ok(r.state.report.includes('雷霆大思考 -120 T'));
  }
  assert.ok(!r.state.effects.has('C43-08'));
  r.state.me.t = 1;
  r.start({ company: 'Xiaomi' });
  finish(r);
  assert.equal(r.state.me.t, 0);
  r.start({ company: 'DeepSeek' });
  assert.equal(r.state.me.t, 800);
  assert.equal(r.state.me.pos, 15);
  assert.equal(run().state.log.length, 0);
});
test('满槽余额恰好等于报价不可替换，可领补贴', () => {
  const r = run();
  const s = r.state;
  s.me.gear = [cards.get('C20-01'), cards.get('C20-01')];
  s.me.t = 800;
  const q = r.start({ company: 'NVIDIA' });
  assert.equal(s.me.t, 1200);
  assert.equal(r.answer(q, 0), q);
  assert.equal(r.answer(q, 1), q);
  r.answer(q, 2);
  assert.equal(s.me.t, 1300);
  assert.equal(power(s), 400);
});
test('改抽和追加移动不连抽，主动选牌只结算一次', () => {
  const r = run(9);
  const s = r.state;
  r.start({ company: 'ByteDance' });
  const move = r.answer(r.pending, 1);
  assert.equal(move.kind, 'receipt');
  assert.equal(r.answer(move).kind, 'move');
  finish(r);
  assert.equal(s.me.pos, 10);
  assert.equal(s.report.filter((v) => v.includes('抽到')).length, 1);
  const b = run(5);
  b.state.effects.set('C53-01', { left: 1 });
  const q = b.start({ company: 'OpenAI' });
  const swap = b.answer(q, 1);
  assert.notEqual(swap.card.id, q.card.id);
  assert.equal(b.state.redrawn, true);
  finish(b);
  assert.equal(b.state.log.length, 1);
});
test('云端还是本地同轮停掉装备产出并免除深度思考费用，之后恢复', () => {
  const r = run(9),
    s = r.state;
  s.me.gear.push(cards.get('C20-01'));
  r.answer(r.start({ company: 'Xiaomi' }), 1);
  finish(r);
  const before = s.me.t;
  const mode = r.start({ choose: true });
  assert.equal(s.me.t, before + 200);
  assert.match(mode.options[2].label, /免费/);
  r.answer(mode, 2);
  assert.equal(s.me.t, before + 200);
  r.answer(r.pending, 0);
  finish(r, true);
  const nextMode = r.start({ choose: true });
  assert.match(nextMode.options[2].label, /500/);
  assert.equal(s.me.t, before + 500);
});
test('改抽不会抽回原卡，追加移动落在公司不再触发公司卡', () => {
  const r = createCardRun(
    route.map((t) => (t.id === 10 ? { ...t, company: companies.get('AMD'), kind: 'company' } : t)),
    'DeepSeek',
    () => 0.99,
  );
  const choice = r.start({ company: 'ByteDance' });
  const receipt = r.answer(choice, 1);
  const move = r.answer(receipt);
  assert.equal(r.answer(move), undefined);
  assert.equal(r.state.me.pos, 10);
  assert.equal(r.state.log.length, 1);
});
test('12 位角色的主场和客场按公司归属识别，三家厂商都不提供主场', () => {
  for (const g of companies.values()) {
    const r = run(0, g.avatar || 'DeepSeek');
    const event = r.start({ company: g.key });
    assert.equal(event.kind, g.hw ? 'choice' : 'hand');
    if (!g.hw) assert.equal(event.hand.length, 3);
    const away = run(0, g.avatar === 'DeepSeek' ? 'GPT' : 'DeepSeek');
    assert.notEqual(away.start({ company: g.key }).kind, 'hand');
  }
});
test('大白饭按吃饭前余额续碗，防御性回答扣 260 T 并保留正常行动', () => {
  const r = run(4, 'GPT');
  r.state.me.t = 599;
  assert.equal(r.start({ company: 'DeepSeek' }).delta, 600);
  const b = run(5);
  assert.equal(b.start({ company: 'OpenAI' }).delta, -260);
  finish(b);
  assert.equal(b.start().kind, 'move');
});
