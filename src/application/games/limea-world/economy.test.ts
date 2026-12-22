import test from 'node:test';
import assert from 'node:assert/strict';
import type { WorldTransfer } from '../../ports/game-store.ts';
import {
  approvalProblem,
  initialCash,
  overhead,
  type World,
} from '../../../shared/games/limea-world/world.ts';
import type { MarketAction } from '../../../shared/games/limea-world/market.ts';
import { openBusiness, refreshBusiness } from './economy.ts';
import { businessCommand, initial, plan, resolveTurn, type Intent, type State } from './rules.ts';
import { decisionReply, materials } from './agents.ts';

function company(seed = 1, people: World['people'] = []) {
  let state: State = openBusiness(initial('青柠', people, seed));
  const transfers: WorldTransfer[] = [];
  function run(cmd: Intent | MarketAction) {
    const before = state.cash;
    const start = transfers.length;
    if (cmd.kind === 'bid' || cmd.kind === 'list' || cmd.kind === 'buy-license')
      state = businessCommand(state, cmd, transfers);
    else {
      const turn = plan(state, cmd, 'local', 0);
      if (cmd.kind === 'advance') assert.deepEqual(turn.actors, []);
      state = resolveTurn(state, turn, transfers);
    }
    let net = 0;
    for (const row of transfers.slice(start)) {
      if (row.to === 'company') net += row.amount;
      if (row.from === 'company') net -= row.amount;
    }
    assert.equal((state.cash - before) * 100, net);
    assert.equal(state.cash, initialCash + state.ledger.reduce((n, r) => n + r.amount, 0));
    assert.ok(state.market!.held >= 0 && state.market!.held <= state.cash);
    return state;
  }
  return { run, transfers, read: () => state, advance: () => run({ kind: 'advance' }) };
}

test('同一市场的三条经营路线都能盈利和亏损，账本、工时与流水逐日相符', () => {
  function play(route: 'forum' | 'video' | 'sponsor' | 'service' | 'idle', quote = 0) {
    const f = company();
    if (route === 'service') f.run({ kind: 'buy-license' });
    if (route === 'forum' || route === 'video')
      f.run({ kind: 'approve', project: 1, channel: route });
    if (route === 'sponsor') f.run({ kind: 'approve', project: 2, channel: 'video' });
    for (let d = 1; d <= 30; d++) {
      const s = f.read();
      assert.equal(s.day, d);
      assert.equal(s.closed, false);
      const job = s.market!.offers.find((o) => o.kind === route && !o.blocked && o.deadline === d);
      if (job) f.run({ kind: 'bid', offer: job.id, amount: quote });
      f.advance();
    }
    const s = f.read(),
      m = s.market!;
    assert.equal(s.day, 30);
    assert.equal(s.closed, true);
    assert.equal(m.held, 0);
    assert.equal(m.reports.length, 30);
    assert.equal(m.profit, s.cash - initialCash);
    assert.equal(new Set(f.transfers.map((t) => t.id)).size, f.transfers.length);
    assert.equal(
      m.contracts.some((c) => c.status === 'working'),
      false,
    );
    assert.equal(f.transfers.filter((t) => t.kind === 'payroll').length, 1);
    assert.ok(s.posts.some((p) => p.text.includes('免费')));
    assert.ok(m.openSource);
    assert.throws(() => f.advance(), /game-rule/);
    return s;
  }
  const idle = play('idle');
  assert.equal(idle.cash, initialCash - overhead);
  assert.equal(idle.market!.verdict, 'loss');
  assert.equal(play('forum').market!.verdict, 'profit');
  assert.equal(play('video').market!.verdict, 'loss');
  assert.equal(play('sponsor', 3400).market!.verdict, 'profit');
  assert.equal(play('sponsor', 2000).market!.verdict, 'loss');
  assert.equal(play('service', 3100).market!.verdict, 'profit');
  assert.equal(play('service', 2700).market!.verdict, 'loss');
});

test('手动批准、本地助理与员工工具批准同一提案，整月逐笔成交和对手决策一致', () => {
  function play(control: 'manual' | 'local' | 'tool') {
    const employee = {
      role: 'assistant' as const,
      name: '小鲸',
      characterId: 'abc',
      model: 'A',
      instruction: '',
    };
    let s: State = openBusiness(initial('青柠', control === 'tool' ? [employee] : [], 6));
    const rows: WorldTransfer[] = [];
    const turn = plan(
      s,
      control === 'manual'
        ? { kind: 'approve', project: 1, channel: 'forum' }
        : { kind: 'ask', role: 'assistant', text: '批准《咔嚓合影》' },
      'start',
      0,
    );
    if (control === 'tool') {
      assert.deepEqual(turn.actors, ['assistant']);
      const { reply, approval } = decisionReply(s, turn, 'assistant', 'approve', {
        projectId: 1,
        note: '按原定预算和渠道执行。',
      });
      turn.answers.assistant = { ...reply, approval };
    }
    s = resolveTurn(s, turn, rows);
    assert.equal(s.projects[0]!.status, 'active');
    for (let day = 1; day <= 30; day++) {
      const step = plan(s, { kind: 'advance' }, String(day), 0);
      assert.deepEqual(step.actors, []);
      s = resolveTurn(s, step, rows);
    }
    return { rows, market: s.market, economy: s.economy, projects: s.projects, cash: s.cash };
  }
  const manual = play('manual');
  assert.deepEqual(play('local'), manual);
  assert.deepEqual(play('tool'), manual);
});

test('两天退款期按原单冲销，暂停期间不再销售，旧价不受重定价影响', () => {
  const f = company();
  f.run({ kind: 'approve', project: 1, channel: 'forum' });
  f.advance();
  f.advance();
  const launch = f.advance(),
    p = launch.projects[0]!;
  assert.ok(p.orders > 0);
  assert.equal(p.refunds, 0);
  assert.equal(launch.market!.held, p.revenue);
  assert.throws(() => f.run({ kind: 'list', project: 1, price: 0, paused: false }), /game-rule/);
  f.run({ kind: 'list', project: 1, price: 79, paused: true });
  assert.equal(f.advance().market!.held, p.revenue);
  const cleared = f.advance();
  assert.equal(cleared.market!.held, 0);
  assert.equal(cleared.projects[0]!.orders, p.orders);
  const refunds = f.transfers.filter((t) => t.kind === 'refund' && t.from === 'company');
  assert.ok(refunds.length);
  for (const refund of refunds) {
    const original = f.transfers.find((row) => row.id === refund.reference)!;
    assert.equal(refund.day, original.day + 2);
    assert.equal(refund.amount, 2900);
    assert.equal(refund.to, original.from);
  }
  assert.equal(cleared.projects[0]!.revenue, p.revenue - refunds.length * 29);
  f.run({ kind: 'list', project: 1, price: 29, paused: false });
  assert.ok(f.advance().projects[0]!.orders > p.orders);
});

test('投标冻结当日预算和兼职岗位，撤回释放，商业合作期间不得撤下最后一份样片', () => {
  const common = { name: '同事', characterId: 'abc', model: '', instruction: '' };
  const f = company(1, [
    { role: 'studio', ...common },
    { role: 'product', ...common },
  ]);
  const offer = { kind: 'bid', offer: 1, amount: 2800 } as const;
  assert.throws(() => f.run({ ...offer, amount: 1 }), /game-rule/);
  const b = f.run(offer);
  assert.equal(b.market!.held, 400);
  assert.equal(approvalProblem(b, b.projects[0]!), 'occupied');
  assert.throws(() => f.run({ kind: 'approve', project: 1, channel: 'forum' }), /game-rule/);
  assert.equal(f.run({ ...offer, amount: 0 }).market!.held, 0);
  f.run({ kind: 'approve', project: 2, channel: 'video' });
  const sponsor = { kind: 'bid', offer: 13, amount: 3000 } as const;
  assert.throws(() => f.run(sponsor), /game-rule/);
  f.advance();
  f.advance();
  f.run(sponsor);
  const pause = { kind: 'list', project: 2, price: 0, paused: true } as const;
  assert.throws(() => f.run(pause), /game-rule/);
  f.run({ ...sponsor, amount: 0 });
  f.run(pause);
  assert.throws(() => f.run(sponsor), /game-rule/);
  f.run({ kind: 'buy-license' });
  assert.throws(() => f.run({ kind: 'buy-license' }), /game-rule/);
  assert.equal(f.read().market!.offers.find((o) => o.kind === 'service')!.days, 2);
});

test('月末先预留工资，缺口记违约，后两日只能结旧账', () => {
  const s = openBusiness(initial('海岛', [], 40));
  s.day = 30;
  s.cash = 20050;
  refreshBusiness(s);
  assert.equal(s.market.wageReserve, 20000);
  assert.throws(() => businessCommand(s, { kind: 'buy-license' }, []), /game-rule/);
  s.cash = 12000;
  refreshBusiness(s);
  const end = resolveTurn(s, plan(s, { kind: 'advance' }, 'end', 0));
  assert.equal(end.market!.verdict, 'default');
  assert.equal(end.market!.arrears, 8000);
  assert.equal(end.cash, 0);
  assert.equal(end.market!.profit, -108000);
});

test('投标数据与私人判断仅限公司内部，员工不获取原单、种子或同行财务', () => {
  const f = company();
  const s = f.run({ kind: 'bid', offer: 1, amount: 2843 });
  const turn = plan(s, { kind: 'ask', role: 'assistant', text: '最近能做什么' }, 'test', 0);
  const assistant = JSON.stringify(materials(s, turn, 'assistant'));
  assert.match(assistant, /2843/);
  assert.doesNotMatch(assistant, /seed|adBudget|pending|contractors/);
  const publicData = materials(s, plan(s, { kind: 'advance' }, 'public', 0), 'rivalA');
  assert.doesNotMatch(JSON.stringify(publicData), /2843|cash|adBudget|contractors/);
});
