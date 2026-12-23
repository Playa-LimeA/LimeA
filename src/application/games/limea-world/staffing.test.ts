import assert from 'node:assert/strict';
import test from 'node:test';
import { initialDelegation } from '../../../shared/games/limea-world/delegation.ts';
import { initialDirector } from '../../../shared/games/limea-world/director.ts';
import {
  canAssign,
  departmentStaff,
  validStaffing,
} from '../../../shared/games/limea-world/staffing.ts';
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
  assert.equal(approvalProblem(late, p), null);
  const cross = turn(late, approve);
  assert.equal(cross.projects[0]!.due, 31);
  const nextMonth = turn(turn(cross, advance), advance);
  assert.equal(nextMonth.projects[0]!.status, 'active');
  assert.equal(turn(nextMonth, advance).projects[0]!.status, 'sold');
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

test('末批报价可跨月交付，退掉提速软件后按原人选重算工期', () => {
  const start = company(sharedManager);
  start.day = 26;
  refreshBusiness(start);
  const s = hire(turn(start, approve), 'studio-1');
  const offer = { ...bid, offer: 12 };
  const eligible = businessCommand(s, offer, []);
  assert.equal(eligible.market!.offers[0]!.workerId, 'studio-1');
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
  const returned = businessCommand(quoted, refund, rows);
  assert.equal(returned.cash, s.cash);
  assert.equal(returned.market!.offers[0]!.workerId, 'studio-1');
  const next = turn(returned, advance);
  const due = next.market!.contracts[0]!.due;
  assert.ok(due > 30);
  let delivered = next;
  while (delivered.day <= due && !delivered.closed) delivered = turn(delivered, advance);
  assert.equal(delivered.market!.contracts[0]!.status, 'paid');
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
  assert.equal(end.day, 31);
  assert.equal(accruedWages(end), 380);
  assert.equal(monthlyPayroll(end), overhead + 380 * 30);
  assert.equal(hire(end, 'growth-2').staffing!.hires.at(-1)!.hiredDay, 31);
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
  assert.equal(end.market!.verdict, 'running');
  assert.equal(end.market!.arrears, 50);
  assert.equal(end.market!.profit, -initialCash - 50);
  assert.equal(rows.find((r) => r.kind === 'payroll')!.amount, 2005000);
});

const rest = { kind: 'rest', worker: 'manager-product' } as const;
const raise = { kind: 'raise', worker: 'product-1' } as const;

test('只有玩家能安排休整和加薪，拒绝自定待遇、无效人选、旧局、执行中和已结账', () => {
  const s = hire(company(), 'product-1');
  const request = { op: 'act', matchId: 'test', clientActionId: 'staffing', sequence: 0 };
  const pending = plan(s, { kind: 'ask', role: 'assistant', text: '你好' }, 'ask', 0);
  const old = structuredClone(s);
  delete old.staffing;
  for (const command of [rest, raise]) {
    assert.ok(worldRequestSchema.safeParse({ ...request, command }).success);
    for (const extra of [{ dailyWage: 5 }, { energy: 100 }, { day: 0 }]) {
      assert.ok(
        !worldRequestSchema.safeParse({ ...request, command: { ...command, ...extra } }).success,
      );
    }
    for (const invalid of [old, { ...s, taskState: pending }, { ...s, closed: true }]) {
      assert.throws(() => businessCommand(invalid, command, []), /game-rule/);
    }
    assert.throws(() => businessCommand(s, { ...command, worker: 'product-2' }, []), /game-rule/);
  }
  assert.throws(() => businessCommand(s, { ...raise, worker: rest.worker }, []), /game-rule/);
  for (const text of ['替林知夏加薪', '让产品主管今天休整']) {
    assert.equal(delegationRequest(s, { kind: 'ask', role: 'assistant', text }), undefined);
  }
});

test('兼岗按人扣精力，交付日计入工日，主管休整时不能接单或投标', () => {
  const s = company(sharedManager);
  const ready = turn(s, approve);
  assert.throws(() => businessCommand(ready, rest, []), /game-rule/);
  let active = ready;
  for (let i = 1; i <= 3; i++) {
    active = turn(active, advance);
    for (const role of ['product', 'studio'] as const) {
      const manager = departmentStaff(active, role)[0]!;
      assert.equal(manager.daysWorked, i);
      assert.equal(manager.energy, 100 - 14 * i);
    }
  }
  const dayOff = businessCommand(active, rest, []);
  assert.ok(departmentStaff(dayOff, 'studio')[0]!.resting);
  assert.equal(occupied(dayOff, 'product'), true);
  assert.equal(dayOff.market!.offers[0]!.blocked, 'busy');
  assert.throws(() => businessCommand(dayOff, rest, []), /game-rule/);
  const extra = hire(dayOff, 'product-1');
  const proposal = turn(extra, { kind: 'pitch', role: 'product' });
  assert.deepEqual(projectSchedule(proposal, proposal.projects.at(-1)!).workerIds, ['product-1']);
  const rested = departmentStaff(turn(dayOff, advance), 'product')[0]!;
  assert.equal(rested.energy, 100);
  assert.equal(rested.resting, false);
  assert.equal(departmentStaff(turn(active, advance), 'studio')[0]!.energy, 82);
});

test('已有招聘记录的旧局不追扣工日或重置薪资，恢复时拒绝损坏的精力档案', () => {
  const s = hire(company(), 'product-1');
  const current = turn(s, { ...approve, workers: 2 });
  const old = turn(current, advance);
  delete old.staffing!.care;
  assert.ok(validStaffing(old));
  const next = turn(old, advance);
  const worker = departmentStaff(next, 'product')[1]!;
  assert.equal(worker.daysWorked, 1);
  assert.equal(worker.energy, 86);
  assert.equal(accruedWages(next), 3 * 150);
  assert.equal(monthlyPayroll(next), overhead + 30 * 150);
  const care = next.staffing!.care!;
  care['product-1']!.energy = 101;
  assert.equal(validStaffing(next), false);
});

test('精力恰好 30 仍可开工，跌破后不影响已接项目，下一单由空闲员工接手', () => {
  const people = [...sharedManager, { ...sharedManager[0]!, role: 'growth' as const }];
  let s = turn(company(people), approve);
  while (s.day < 4) s = turn(s, advance);
  s = turn(s, { ...approve, project: 2 });
  while (s.day < 6) s = turn(s, advance);
  const manager = departmentStaff(s, 'studio')[0]!;
  assert.equal(manager.energy, 30);
  assert.equal(canAssign(manager), true);
  s = turn(turn(s, { kind: 'pitch', role: 'studio' }), { ...approve, project: 3 });
  assert.throws(() => businessCommand(s, { ...rest, worker: manager.id }, []), /game-rule/);
  while (s.day < 9) s = turn(s, advance);
  assert.equal(s.projects[2]!.status, 'sold');
  assert.equal(departmentStaff(s, 'studio')[0]!.energy, 0);
  assert.equal(s.market!.offers[0]!.blocked, 'busy');
  const extra = hire(s, 'studio-1');
  const assignment = turn(turn(extra, { kind: 'pitch', role: 'studio' }), {
    ...approve,
    project: 4,
  });
  assert.deepEqual(assignment.projects[3]!.workerIds, ['studio-1']);
});

// 主管与新员工一起做三个各需两天的项目，走实际审批与逐日结算，避免伪造加薪申请。
function sixWorkdays(role: 'product' | 'studio', start = 1, earlyRaise = false) {
  let s: State = company();
  while (s.day < start) s = turn(s, advance);
  s = hire(s, role === 'product' ? 'product-1' : 'studio-2');
  for (let i = 0; i < 3; i++) {
    s = turn(s, { kind: 'pitch', role });
    s = turn(s, { ...approve, project: s.projects.length, workers: 2 });
    if (i === 0 && earlyRaise) s = businessCommand(s, raise, []);
    s = turn(turn(s, advance), advance);
  }
  return s;
}

test('在岗时主动加薪可留人，未处理申请的空闲员工仅计薪至截止日', () => {
  const kept = sixWorkdays('product', 3, true);
  const unraised = sixWorkdays('product', 3);
  const stay = departmentStaff(kept, 'product')[1]!;
  assert.equal(stay.raiseDue, undefined);
  assert.equal(stay.raisedDay, 3);
  assert.equal(stay.energy, 16);
  assert.equal(monthlyPayroll(kept), overhead + 28 * 180);
  let quit = unraised;
  while (quit.day <= 11) quit = turn(quit, advance);
  assert.equal(departmentStaff(quit, 'product')[1]!.leftDay, 11);
  assert.equal(monthlyPayroll(quit), overhead + 9 * 150);
  assert.equal(accruedWages(quit), 9 * 150);
});

test('第六个工日结束后低精力暂停派工，第三天仍可加薪留人，按实际生效日分段计薪', () => {
  const s = sixWorkdays('product');
  const [lead, hire] = departmentStaff(s, 'product');
  assert.equal(lead!.raiseDue, undefined);
  assert.equal(hire!.daysWorked, 6);
  assert.equal(hire!.energy, 16);
  assert.equal(hire!.raiseDue, 9);
  assert.equal(approvalProblem(s, s.projects[0]!), 'occupied');
  assert.equal(canAssign(hire!), false);
  const resting = businessCommand(s, { ...rest, worker: 'product-1' }, []);
  const recovered = turn(resting, advance);
  const [manager, person] = departmentStaff(recovered, 'product');
  assert.equal(manager!.energy, 40);
  assert.equal(person!.energy, 61);
  assert.equal(canAssign(person!), true);
  const lastChance = turn(recovered, advance);
  const rows: WorldTransfer[] = [];
  let kept: State = businessCommand(lastChance, raise, rows);
  assert.deepEqual(rows, []);
  assert.equal(kept.cash, lastChance.cash);
  const promoted = departmentStaff(kept, 'product')[1]!;
  assert.equal(promoted.raisedDay, 9);
  assert.equal(promoted.dailyWage, 180);
  assert.equal(promoted.raiseDue, undefined);
  assert.throws(() => businessCommand(kept, raise, []), /game-rule/);
  assert.equal(accruedWages(kept), 8 * 150 + 180);
  const total = overhead + 8 * 150 + 22 * 180;
  assert.equal(monthlyPayroll(kept), total);
  while (kept.day < 30) kept = turn(kept, advance, rows);
  assert.equal(kept.market!.wageReserve, total);
  assert.equal(departmentStaff(kept, 'product')[1]!.leftDay, undefined);
  const closed = turn(kept, advance, rows);
  assert.equal(closed.market!.arrears, 0);
  assert.equal(monthlyPayroll(closed), overhead + 30 * 180);
  assert.deepEqual(
    rows.filter((r) => r.kind === 'payroll').map((r) => r.amount),
    [total * 100],
  );
});

test('逾期未加薪的员工在交付后离职，保留本月工资和工作历史，不重复招聘', () => {
  const s = turn(sixWorkdays('product'), advance);
  const scheduled = turn(s, { ...approve, workers: 1 });
  const proposal = turn(scheduled, { kind: 'pitch', role: 'product' });
  const busy = turn(proposal, { ...approve, project: proposal.projects.length });
  const waiting = turn(turn(busy, advance), advance);
  assert.equal(waiting.day, 10);
  const worker = departmentStaff(waiting, 'product')[1]!;
  assert.equal(worker.leaving, true);
  assert.equal(worker.assignment?.due, 10);
  assert.throws(() => businessCommand(waiting, raise, []), /game-rule/);
  const completed = turn(waiting, advance);
  assert.equal(completed.projects.at(-1)!.status, 'sold');
  const departed = departmentStaff(completed, 'product')[1]!;
  assert.equal(departed.leftDay, 10);
  assert.equal(departed.daysWorked, 9);
  assert.equal(departed.energy, 0);
  assert.equal(canAssign(departed), false);
  assert.ok(validStaffing(completed));
  assert.throws(
    () => businessCommand(completed, { ...rest, worker: 'product-1' }, []),
    /game-rule/,
  );
  assert.throws(() => businessCommand(completed, raise, []), /game-rule/);
  assert.throws(() => hire(completed, 'product-1'), /game-rule/);
  assert.equal(accruedWages(completed), 10 * 150);
  assert.equal(monthlyPayroll(turn(completed, advance)), overhead + 10 * 150);
  assert.equal(monthlyPayroll({ ...completed, day: 31 }), overhead);
  assert.equal(accruedWages({ ...completed, day: 31 }), 0);
});

test('离职截止日仍有报价时，撤标、落选即时离岗，中标则保留人手至履约', () => {
  const s = turn(turn(sixWorkdays('studio', 2), advance), advance);
  const ready = businessCommand(s, { ...rest, worker: 'manager-studio' }, []);
  const quote = { ...bid, offer: 6 };
  const pending = businessCommand(ready, quote, []);
  assert.equal(pending.market!.offers[0]!.workerId, 'studio-2');
  const waiting = turn(pending, advance);
  const worker = departmentStaff(waiting, 'studio')[1]!;
  assert.equal(worker.leaving, true);
  assert.equal(worker.assignment?.kind, 'bid');
  assert.equal(worker.energy, 64);
  assert.equal(worker.daysWorked, 6);
  const withdrawn = businessCommand(waiting, { ...quote, amount: 0 }, []);
  assert.equal(departmentStaff(withdrawn, 'studio')[1]!.leftDay, 11);
  const lost = turn(businessCommand(waiting, { ...quote, amount: 4000 }, []), advance);
  assert.equal(lost.market!.contracts.at(-1)!.status, 'lost');
  assert.equal(departmentStaff(lost, 'studio')[1]!.leftDay, 11);
  const won = turn(waiting, advance);
  assert.equal(departmentStaff(won, 'studio')[1]!.assignment?.kind, 'contract');
  assert.equal(departmentStaff(won, 'studio')[1]!.daysWorked, 6);
  const delivered = turn(turn(turn(won, advance), advance), advance);
  assert.equal(delivered.market!.contracts.at(-1)!.status, 'paid');
  const left = departmentStaff(delivered, 'studio')[1]!;
  assert.equal(left.leftDay, 14);
  assert.equal(left.daysWorked, 9);
  assert.equal(monthlyPayroll(delivered), overhead + 13 * 230);
});

test('月底申请允许跨月，主动加薪立即更新第30天工资预留', () => {
  const day28 = sixWorkdays('product', 22);
  assert.equal(departmentStaff(day28, 'product')[1]!.raiseDue, 30);
  const day29 = sixWorkdays('product', 23);
  assert.equal(departmentStaff(day29, 'product')[1]!.raiseDue, 31);
  const monthEnd = turn(day29, advance);
  const promoted = businessCommand(monthEnd, raise, []);
  assert.equal(promoted.market!.wageReserve, overhead + 7 * 150 + 180);
  assert.equal(promoted.market!.held - monthEnd.market!.held, 30);
  const next = turn(monthEnd, advance);
  assert.equal(validStaffing(next), true);
  assert.equal(departmentStaff(next, 'product')[1]!.raiseDue, 31);
  assert.equal(accruedWages(businessCommand(next, raise, [])), 180);
});

test('停业日保留当天刚提出加薪和刚开始离职交接的员工，读档仍有效', () => {
  const s = company();
  s.day = 24;
  const first = hire(s, 'product-1');
  first.day = 27;
  const last = hire(first, 'product-2');
  last.day = 32;
  last.cash = 0;
  last.market!.arrears = overhead;
  last.staffing!.care = {
    'product-1': { energy: 40, daysWorked: 6, raiseDue: 32 },
    'product-2': { energy: 30, daysWorked: 5 },
  };
  Object.assign(last.projects[0]!, {
    status: 'active',
    due: 33,
    workerIds: ['product-1', 'product-2'],
  });
  assert.ok(validStaffing(last));
  const stopped = turn(last, advance);
  assert.equal(stopped.closed, true);
  assert.equal(stopped.day, 32);
  const [, leaving, applicant] = departmentStaff(stopped, 'product');
  assert.equal(leaving!.leaving, true);
  assert.equal(applicant!.raiseDue, 35);
  assert.ok(validStaffing(stopped));
  assert.equal(validStaffing({ ...stopped, closed: false }), false);
});
