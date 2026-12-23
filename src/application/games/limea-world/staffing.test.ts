import assert from 'node:assert/strict';
import test from 'node:test';
import { initialDelegation } from '../../../shared/games/limea-world/delegation.ts';
import { initialDirector } from '../../../shared/games/limea-world/director.ts';
import { departmentStaff, validStaffing } from '../../../shared/games/limea-world/staffing.ts';
import {
  accruedWages,
  approvalProblem,
  initialCash,
  monthlyPayroll,
  occupied,
  overhead,
  projectSchedule,
  worldRequestSchema,
  type World,
} from '../../../shared/games/limea-world/world.ts';
import type { WorldTransfer } from '../../ports/game-store.ts';
import { initialCommerce } from './commerce.ts';
import { delegationRequest } from './delegation.ts';
import { openBusiness, refreshBusiness } from './economy.ts';
import { businessCommand, initial, plan, resolveTurn, type Intent, type State } from './rules.ts';

function company(people: World['people'] = []) {
  return openBusiness({
    ...initial('海岛', people, 1),
    staffing: { hires: [] },
    commerce: initialCommerce(),
    director: initialDirector(),
    delegation: initialDelegation(),
  });
}
function turn(s: State, command: Intent, rows: WorldTransfer[] = []) {
  return resolveTurn(s, plan(s, command, 'local', 0), rows);
}
function hire(s: State, candidate: string) {
  const rows: WorldTransfer[] = [];
  const after = businessCommand(s, { kind: 'hire', candidate }, rows);
  assert.equal(after.cash, s.cash);
  assert.equal(after.market!.profit, s.market!.profit);
  assert.deepEqual(after.people, s.people);
  assert.deepEqual(rows, []);
  return after;
}
const approve = { kind: 'approve', project: 1, channel: 'forum' } as const;
const advance = { kind: 'advance' } as const;
const bid = { kind: 'bid', offer: 1, amount: 2000 } as const;
const sharedManager = (['studio', 'product'] as const).map((role) => ({
  role,
  name: '同事',
  characterId: 'abc',
  model: '',
  instruction: '',
}));

test('只能从固定名单招聘，不能代招、重复入职、伪造待遇或在任务期间改动人员', () => {
  const s = company();
  const command = { kind: 'hire', candidate: 'product-1' } as const;
  const request = { op: 'act', matchId: 'test', clientActionId: 'staffing', sequence: 0 };
  assert.ok(worldRequestSchema.safeParse({ ...request, command }).success);
  for (const invalid of [
    { ...command, dailyWage: 0 },
    { ...approve, workers: 0 },
    { ...approve, workers: 4 },
  ])
    assert.ok(!worldRequestSchema.safeParse({ ...request, command: invalid }).success);
  assert.equal(
    delegationRequest(s, { kind: 'ask', role: 'assistant', text: '请帮我招聘林知夏' }),
    undefined,
  );
  assert.throws(() => hire(s, 'unknown'), /game-rule/);
  const pending = plan(s, { kind: 'ask', role: 'assistant', text: '你好' }, 'ask', 0);
  assert.throws(() => hire({ ...s, taskState: pending }, 'product-1'), /game-rule/);
  const after = hire(s, 'product-1');
  assert.equal(s.staffing!.hires.length, 0);
  assert.equal(after.staffing!.hires[0]!.name, '林知夏');
  assert.ok(validStaffing(after));
  assert.throws(() => hire(after, 'product-1'), /game-rule/);
  after.staffing!.hires[0]!.hiredDay = 3;
  assert.equal(validStaffing(after), false);
});

test('缺少用工记录的第四版旧局沿用原工期、兼岗和工资，不追加入职或派员记录', () => {
  const s = company(sharedManager);
  delete s.staffing;
  assert.throws(() => hire(s, 'product-1'), /game-rule/);
  assert.throws(() => turn(s, { ...approve, workers: 2 }), /game-rule/);
  const active = turn(s, approve);
  assert.equal(active.projects[0]!.due, 3);
  assert.equal('workerIds' in active.projects[0]!, false);
  assert.equal(active.market!.offers[0]!.blocked, 'busy');
  assert.equal('staffing' in active, false);
  assert.equal(monthlyPayroll(active), overhead);
});

test('多人仅加速获批的项目，跨日锁定工期，交付后可再次分派；聊天审批只派一人', () => {
  const s = hire(company(), 'product-1');
  const p = s.projects[0]!;
  assert.equal(projectSchedule(s, p).due, 3);
  assert.equal(projectSchedule(s, p, 2).due, 2);
  assert.throws(() => turn(s, { ...approve, workers: 3 }), /game-rule/);
  const fast = turn(s, { ...approve, workers: 2 });
  assert.equal(fast.cash, initialCash - p.cost);
  assert.equal(fast.projects[0]!.workerIds!.length, 2);
  assert.ok(occupied(fast, 'product'));
  const later = hire(turn(fast, advance), 'product-2');
  assert.equal(later.projects[0]!.due, 2);
  assert.deepEqual(
    departmentStaff(later, 'product').map((m) => m.assignment?.kind),
    ['project', 'project', undefined],
  );
  assert.ok(departmentStaff(turn(later, advance), 'product').every((m) => !m.assignment));
  const manual = turn(s, approve);
  const chat = turn(s, { kind: 'ask', role: 'assistant', text: '批准《咔嚓合影》' });
  assert.deepEqual(chat.projects, manual.projects);
  assert.equal(chat.projects[0]!.workerIds!.length, 1);
  const second = turn(turn(chat, { kind: 'pitch', role: 'product' }), { ...approve, project: 3 });
  assert.deepEqual(second.projects[2]!.workerIds, ['product-1']);
  assert.ok(occupied(second, 'product'));
  const late = { ...s, day: 29 };
  assert.equal(approvalProblem(late, p), 'late');
  assert.equal(turn(late, { ...approve, workers: 2 }).projects[0]!.due, 30);
});

test('投标和项目共享兼岗主管，改价保留人选，撤标、落选和验收按实际进度释放', () => {
  const s = company(sharedManager);
  const quoted = businessCommand(s, bid, []);
  assert.equal(approvalProblem(quoted, quoted.projects[0]!), 'occupied');
  assert.equal(departmentStaff(quoted, 'product')[0]!.assignment!.kind, 'bid');
  const withdrawn = businessCommand(quoted, { ...bid, amount: 0 }, []);
  assert.equal(withdrawn.market!.held, 0);
  assert.equal(occupied(withdrawn, 'product'), false);
  const lost = turn(businessCommand(quoted, { ...bid, amount: 4000 }, []), advance);
  assert.equal(lost.market!.contracts[0]!.status, 'lost');
  assert.equal(occupied(lost, 'product'), false);

  const busy = turn(withdrawn, approve);
  assert.throws(() => businessCommand(busy, bid, []), /game-rule/);
  const extra = hire(busy, 'studio-2');
  const first = businessCommand(extra, { ...bid, amount: 3000 }, []);
  const rebid = businessCommand(first, bid, []);
  assert.equal(rebid.market!.offers[0]!.workerId, 'studio-2');
  assert.equal(rebid.market!.offers[0]!.days, 3);
  const won = turn(rebid, advance);
  const contract = won.market!.contracts[0]!;
  assert.equal(contract.workerId, 'studio-2');
  assert.equal(contract.due, 4);
  assert.equal(occupied(won, 'studio'), true);
  const licensed = businessCommand(won, { kind: 'buy-license' }, []);
  const delivered = turn(turn(licensed, advance), advance);
  assert.equal(departmentStaff(delivered, 'studio')[0]!.assignment, undefined);
  assert.equal(departmentStaff(delivered, 'studio')[1]!.assignment!.due, 4);
  const paid = turn(delivered, advance);
  assert.equal(paid.market!.contracts[0]!.status, 'paid');
  assert.ok(departmentStaff(paid, 'studio').every((m) => !m.assignment));
});

test('商单和外包同一天开放时，先投的商单也能占用兼岗主管', () => {
  const s = company([...sharedManager, { ...sharedManager[0]!, role: 'growth' }]);
  const content = turn(s, { ...approve, project: 2, channel: 'video' });
  const ready = turn(turn(content, advance), advance);
  const sponsor = businessCommand(ready, { ...bid, offer: 13 }, []);
  assert.equal(sponsor.market!.offers[0]!.blocked, 'busy');
  const both = businessCommand(hire(sponsor, 'studio-2'), { ...bid, offer: 2 }, []);
  assert.equal(both.market!.held, 900);
  const signed = turn(turn(both, advance), advance);
  const contracts = signed.market!.contracts;
  assert.deepEqual(
    contracts.map((c) => c.status),
    ['working', 'working'],
  );
  assert.deepEqual(
    contracts.map((c) => c.workerId),
    ['studio-2', 'manager-product'],
  );
  assert.equal(signed.market!.held, 0);
});

test('末批报价必须能在当月交付，退掉提速软件不能使已投的报价跨月', () => {
  const start = company(sharedManager);
  start.day = 26;
  refreshBusiness(start);
  const s = hire(turn(start, approve), 'studio-1');
  const offer = { ...bid, offer: 12 };
  assert.equal(s.market!.offers[0]!.blocked, 'busy');
  assert.throws(() => businessCommand(s, offer, []), /game-rule/);
  const eligible = businessCommand(hire(s, 'studio-2'), offer, []);
  assert.equal(eligible.market!.offers[0]!.workerId, 'studio-2');
  const price = s.market!.rivals[0]!.price;
  const licensed = businessCommand(
    s,
    { kind: 'shop', action: { op: 'buy', vendor: 'rivalA', price } },
    [],
  );
  const quoted = businessCommand(licensed, offer, []);
  assert.equal(quoted.market!.offers[0]!.days, 4);
  const rows: WorldTransfer[] = [];
  const refund = { kind: 'shop', action: { op: 'refund', order: 1 } } as const;
  assert.throws(() => businessCommand(quoted, refund, rows), /game-rule/);
  assert.deepEqual(rows, []);
  assert.equal(turn(quoted, advance).market!.contracts[0]!.due, 30);
  const free = businessCommand(quoted, { ...offer, amount: 0 }, []);
  assert.equal(businessCommand(free, refund, rows).cash, s.cash);
});

test('工资含入职当天，只在月底预留并支付，月底追加录用立即更新预留，账本与分录守恒', () => {
  const rows: WorldTransfer[] = [];
  let s: State = hire(company(), 'product-1');
  assert.equal(accruedWages(s), 150);
  assert.equal(monthlyPayroll(s), overhead + 4500);
  while (s.day < 16) s = turn(s, advance, rows);
  s = hire(s, 'studio-1');
  assert.equal(accruedWages(s), 16 * 150 + 100);
  assert.equal(s.market!.held, 0);
  while (s.day < 30) s = turn(s, advance, rows);
  assert.equal(s.market!.wageReserve, 26000);
  s = hire(s, 'growth-1');
  assert.equal(s.market!.held, 26130);
  const end = turn(s, advance, rows);
  assert.equal(end.cash, initialCash - 26130);
  assert.equal(end.market!.profit, -26130);
  assert.equal(end.market!.arrears, 0);
  assert.equal(end.market!.held, 0);
  assert.deepEqual(
    end.ledger.map((entry) => entry.amount),
    [-26130],
  );
  assert.deepEqual(
    rows.filter((r) => r.kind === 'payroll').map((r) => r.amount),
    [2613000],
  );
  assert.throws(() => hire(end, 'growth-2'), /game-rule/);
});

test('开市先为新增工资预留资金，再处理域名自动续费', () => {
  const s = company();
  s.day = 23;
  s.cash = 21210;
  refreshBusiness(s);
  const registered = businessCommand(
    s,
    {
      kind: 'hosting',
      action: { op: 'register', host: 'hai-dao.top', price: 10 },
    },
    [],
  );
  const policy = businessCommand(
    registered,
    {
      kind: 'hosting',
      action: { op: 'automatic', lease: 1, policy: { cap: 199, count: 1, floor: 0 } },
    },
    [],
  );
  function openMonthEnd(state: State) {
    while (state.day < 30) state = turn(state, advance);
    return state;
  }
  assert.equal(openMonthEnd(policy).cash, 21200 - 199);
  const opening = openMonthEnd(hire(policy, 'product-1'));
  assert.equal(opening.market!.wageReserve, 21200);
  assert.equal(opening.cash, 21200);
  assert.equal(opening.commerce!.hosting.domains[0]!.until, 30);
});

test('不足支付时优先冻结全部可用现金，余款只计一次欠薪', () => {
  const s = company();
  s.day = 30;
  s.cash = 20050;
  refreshBusiness(s);
  const hired = hire(s, 'studio-1');
  assert.equal(hired.market!.held, 20050);
  const rows: WorldTransfer[] = [];
  const end = turn(hired, advance, rows);
  assert.equal(end.cash, 0);
  assert.equal(end.market!.verdict, 'default');
  assert.equal(end.market!.arrears, 50);
  assert.equal(end.market!.profit, -initialCash - 50);
  assert.equal(rows.find((r) => r.kind === 'payroll')!.amount, 2005000);
});
