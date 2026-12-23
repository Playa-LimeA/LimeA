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
    assert.equal(s.day, 31);
    assert.equal(s.closed, false);
    assert.equal(m.verdict, 'running');
    assert.equal(
      m.held,
      s.economy!.pending.reduce((sum, batch) => sum + batch.total, 0),
    );
    assert.equal(m.reports.length, 30);
    assert.equal(m.profit, s.cash - initialCash);
    assert.equal(m.months![0]!.profit, m.profit);
    assert.equal(m.months![0]!.opening, initialCash);
    assert.equal(m.months![0]!.closing, s.cash);
    assert.equal(m.months![0]!.payroll, overhead);
    assert.ok(f.transfers.every((t) => t.day <= 30));
    assert.equal(new Set(f.transfers.map((t) => t.id)).size, f.transfers.length);
    assert.equal(
      m.contracts.some((c) => c.status === 'working'),
      false,
    );
    assert.equal(f.transfers.filter((t) => t.kind === 'payroll').length, 1);
    assert.ok(s.posts.some((p) => p.text.includes('免费')));
    assert.ok(m.openSource);
    assert.equal(f.advance().day, 32);
    return m.profit;
  }
  const idle = play('idle');
  assert.equal(idle, -overhead);
  assert.ok(play('forum') > 0);
  assert.ok(play('video') < 0);
  assert.ok(play('sponsor', 3400) > 0);
  assert.ok(play('sponsor', 2000) < 0);
  assert.ok(play('service', 3100) > 0);
  assert.ok(play('service', 2700) < 0);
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

test('月末先预留工资，缺口冻结可用款，补救两天仍未付清才停业', () => {
  const s = openBusiness(initial('海岛', [], 40));
  s.day = 30;
  s.cash = 20050;
  refreshBusiness(s);
  assert.equal(s.market.wageReserve, 20000);
  assert.throws(() => businessCommand(s, { kind: 'buy-license' }, []), /game-rule/);
  s.cash = 12000;
  refreshBusiness(s);
  const step = (state: State) => resolveTurn(state, plan(state, { kind: 'advance' }, 'end', 0));
  const end = step(s);
  assert.equal(end.market!.verdict, 'running');
  assert.equal(end.market!.arrears, 8000);
  assert.equal(end.cash, 0);
  assert.equal(end.market!.profit, -108000);
  const extra = step(end);
  assert.equal(extra.day, 32);
  assert.equal(extra.closed, false);
  const failed = step(extra);
  assert.equal(failed.closed, true);
  assert.equal(failed.day, 32);
  assert.equal(failed.market!.verdict, 'default');
  assert.equal(failed.market!.arrears, 8000);
  assert.throws(() => step(failed), /game-rule/);
});

test('跨月委托按绝对日交付，月末招标与生产分录编号不重复', () => {
  const f = company();
  for (let day = 1; day <= 64; day++) {
    if ((day - 1) % 30 === 0) {
      const id = 1 + ((day - 1) / 30) * 18;
      const job = f.read().market!.offers[0]!;
      assert.deepEqual([job.id, job.deadline], [id, day]);
      f.run({ kind: 'bid', offer: id, amount: 2000 });
    }
    f.advance();
  }
  const { market: m } = f.read();
  assert.deepEqual(
    m!.contracts.map((c) => [c.id, c.due, c.status]),
    [
      [1, 5, 'paid'],
      [19, 35, 'paid'],
      [37, 65, 'working'],
    ],
  );
  assert.equal(new Set(f.transfers.map((row) => row.id)).size, f.transfers.length);
  assert.deepEqual(
    f.transfers.filter((row) => row.kind === 'payroll').map((row) => row.day),
    [30, 60],
  );
  assert.equal(m!.months![0]!.closing, m!.months![1]!.opening);
  assert.equal(m!.months![1]!.profit, 2000 - 400 - overhead);
});

test('补救日用到期回款补齐欠款，月报留存欠薪快照，次月利润不重复计费', () => {
  const s = openBusiness(initial('海岛', [], 40));
  s.day = 30;
  s.cash = 19500;
  s.ledger.push({ day: 25, label: '前期投入', amount: -80500 });
  s.market.contracts.push({
    id: 12,
    kind: 'service',
    title: '海岛画廊',
    amount: 2400,
    cost: 400,
    status: 'working',
    due: 32,
  });
  s.economy.commissions.jobs.push({ offer: 12, due: 32, amount: 2400, provider: 'company' });
  refreshBusiness(s);
  const transfers: WorldTransfer[] = [];
  const step = (state: State) =>
    resolveTurn(state, plan(state, { kind: 'advance' }, 'end', 0), transfers);
  let next = step(s);
  assert.equal(next.market!.arrears, 500);
  assert.equal(next.market!.months![0]!.profit, -100500);
  next = step(next);
  assert.equal(next.market!.arrears, 500);
  next = step(next);
  assert.equal(next.day, 33);
  assert.equal(next.cash, 1900);
  assert.equal(next.market!.arrears, 0);
  assert.equal(next.closed, false);
  assert.deepEqual(
    transfers.filter((t) => t.kind === 'payroll').map((t) => [t.day, t.amount]),
    [
      [30, 1950000],
      [32, 50000],
    ],
  );
  while (next.day <= 60 && !next.closed) next = step(next);
  const months = next.market!.months!;
  assert.equal(months[0]!.arrears, 500);
  assert.equal(months[1]!.expenses, 2400);
  assert.equal(months[1]!.profit, 2400 - overhead);
  assert.equal(months[0]!.profit + months[1]!.profit, next.market!.profit);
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
