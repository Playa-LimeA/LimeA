import { z } from 'zod';
import { monthStart } from './calendar.ts';
import type { Role, World } from './world.ts';

export const departments = ['product', 'studio', 'growth'] as const;
export type Department = (typeof departments)[number];

export interface Candidate {
  id: string;
  role: Department;
  name: string;
  /** 100 表示一名主管的日工作量。 */
  ability: number;
  dailyWage: number;
}
export const candidates: readonly Candidate[] = [
  { id: 'product-1', role: 'product', name: '林知夏', ability: 100, dailyWage: 150 },
  { id: 'product-2', role: 'product', name: '顾远', ability: 150, dailyWage: 240 },
  { id: 'studio-1', role: 'studio', name: '乔小满', ability: 80, dailyWage: 100 },
  { id: 'studio-2', role: 'studio', name: '程屿', ability: 150, dailyWage: 230 },
  { id: 'growth-1', role: 'growth', name: '苏梨', ability: 100, dailyWage: 130 },
  { id: 'growth-2', role: 'growth', name: '陆星河', ability: 150, dailyWage: 210 },
];

const reviewDays = 6;
const responseDays = 3;
const day = z.number().int().positive();
const hireSchema = z.strictObject({
  id: z.string(),
  role: z.enum(departments),
  name: z.string(),
  ability: z.number().int().positive(),
  dailyWage: z.number().int().positive(),
  hiredDay: day,
});
const careSchema = z.strictObject({
  energy: z.number().int().min(0).max(100),
  daysWorked: z.number().int().nonnegative(),
  resting: z.boolean().optional(),
  raiseDue: day.optional(),
  raisedDay: day.optional(),
  leaving: z.boolean().optional(),
  leftDay: day.optional(),
});
type Care = z.infer<typeof careSchema>;

export interface Staffing {
  /** 入职待遇保持不变，避免调薪后重新计算以前的工资。 */
  hires: z.infer<typeof hireSchema>[];
  /** 用人员编号而非岗位记录，未启用精力规则的存档从满精力、零工日开始。 */
  care?: Record<string, Care>;
}

export interface Worker extends Candidate, Care {
  hiredDay?: number;
  resting: boolean;
  leaving: boolean;
  assignment?: { kind: 'project' | 'bid' | 'contract'; id: number; title: string; due: number };
}
type Schedule = Pick<World, 'people' | 'staffing' | 'projects' | 'market'>;

// 兼岗主管共用首个岗位编号。未绑定的主管各自独立，不需要在业务记录里存角色卡编号。
function supervisor(w: Schedule, role: Department): Candidate {
  const seat = w.people.find((p) => p.role === role);
  const shared =
    seat?.characterId &&
    departments.find((r) =>
      w.people.some((p) => p.role === r && p.characterId === seat.characterId),
    );
  return {
    id: 'manager-' + (shared || role),
    role,
    name: seat?.name ?? '',
    ability: 100,
    dailyWage: 0,
  };
}

function assignment(w: Schedule, id: string): Worker['assignment'] {
  const project = w.projects.find((p) => p.status === 'active' && p.workerIds?.includes(id));
  if (project) return { kind: 'project', id: project.id, title: project.title, due: project.due };
  const contract = w.market?.contracts.find((c) => c.status === 'working' && c.workerId === id);
  if (contract)
    return { kind: 'contract', id: contract.id, title: contract.title, due: contract.due };
  const bid = w.market?.offers.find((o) => o.bid && o.workerId === id);
  if (bid) return { kind: 'bid', id: bid.id, title: bid.title, due: bid.deadline };
}

/** 默认派主管，再按入职顺序派员。占用随原业务记录变更，交付时无需另行解锁。 */
export function departmentStaff(w: Schedule, role: Role): Worker[] {
  const department = departments.find((r) => r === role);
  const staffing = w.staffing;
  if (!staffing || !department) return [];
  const members = [supervisor(w, department), ...staffing.hires.filter((h) => h.role === role)];
  return members.map((member) => {
    const work = assignment(w, member.id);
    const care = staffing.care?.[member.id] ?? { energy: 100, daysWorked: 0 };
    return {
      ...member,
      ...care,
      resting: !!care.resting,
      leaving: !!care.leaving,
      dailyWage: member.dailyWage + (care.raisedDay ? raiseAmount(member.dailyWage) : 0),
      ...(work && { assignment: work }),
    };
  });
}

export function canRest(worker: Worker) {
  return !worker.assignment && !worker.resting && !worker.leaving && !worker.leftDay;
}

export function canAssign(worker: Worker) {
  return canRest(worker) && worker.energy >= 30;
}

export function canRaise(worker: Worker) {
  return !!worker.hiredDay && !worker.raisedDay && !worker.leaving && !worker.leftDay;
}

export function raiseAmount(wage: number) {
  return Math.ceil(wage / 5);
}

/** 只计当月截至 through 的工资。入离职当天均计薪，加薪当天起按新日薪。 */
export function staffWages(staffing: Staffing | undefined, through: number) {
  if (!staffing) return 0;
  const first = monthStart(through);
  return staffing.hires.reduce((sum, hire) => {
    const care = staffing.care?.[hire.id];
    const start = Math.max(first, hire.hiredDay);
    const end = Math.min(through, care?.leftDay ?? through);
    const paidDays = Math.max(0, end - start + 1);
    const raisedDays = care?.raisedDay ? Math.max(0, end - Math.max(start, care.raisedDay) + 1) : 0;
    return sum + paidDays * hire.dailyWage + raisedDays * raiseAmount(hire.dailyWage);
  }, 0);
}

function uniqueWorkers(w: World) {
  const workers = new Map<string, Worker>();
  for (const role of departments)
    for (const worker of departmentStaff(w, role)) workers.set(worker.id, worker);
  return workers;
}

function writableCare(staffing: Staffing, id: string): Care {
  const care: Record<string, Care> = (staffing.care ??= {});
  return (care[id] ??= { energy: 100, daysWorked: 0 });
}

export function careAction(w: World, kind: 'rest' | 'raise', workerId: string) {
  if (!w.staffing || w.closed) return false;
  const worker = uniqueWorkers(w).get(workerId);
  if (!worker) return false;
  if (kind === 'rest') {
    if (!canRest(worker)) return false;
    writableCare(w.staffing, workerId).resting = true;
  } else {
    if (kind !== 'raise' || w.market?.arrears || !canRaise(worker)) return false;
    const care = writableCare(w.staffing, workerId);
    care.raisedDay = w.day;
    delete care.raiseDue;
  }
  return true;
}

/** 在交付和评标前记一次当天的劳动。中标从次日开始履约，交付日仍是工作日。 */
export function closeStaffDay(w: World) {
  if (!w.staffing || w.closed) return;
  for (const worker of uniqueWorkers(w).values()) {
    if (worker.leftDay) continue;
    if (!worker.assignment && !worker.resting && worker.energy === 100 && !worker.raiseDue)
      continue;
    const care = writableCare(w.staffing, worker.id);
    if (!worker.assignment) {
      care.energy = Math.min(100, care.energy + (care.resting ? 45 : 24));
      delete care.resting;
    } else if (worker.assignment.kind !== 'bid') {
      care.energy = Math.max(0, care.energy - 14);
      care.daysWorked++;
      if (canRaise(worker) && care.daysWorked === reviewDays) care.raiseDue = w.day + responseDays;
    }
    if (care.raiseDue && w.day >= care.raiseDue) {
      delete care.raiseDue;
      care.leaving = true;
    }
  }
}

/** 截标后的旧报价仍留在当日列表中。中标者由履约记录继续占用，落选者可离开。 */
export function finishDepartures(w: World, settled = false) {
  if (!w.staffing?.care || w.closed) return;
  for (const { id } of w.staffing.hires) {
    const care = w.staffing.care[id];
    if (!care?.leaving) continue;
    const work = assignment(w, id);
    if (work && !(settled && work.kind === 'bid' && work.due <= w.day)) continue;
    delete care.leaving;
    care.leftDay = w.day;
  }
}

/** 验收固定占用一天，其余工作可分摊。 */
export function productionDays(base: number, ability: number) {
  return 1 + Math.ceil(((base - 1) * 100) / ability);
}

export function validStaffing(w: World) {
  if (!w.staffing || !day.safeParse(w.day).success) return false;
  const { hires, care } = w.staffing;
  if (!Array.isArray(hires) || new Set(hires.map((h) => h?.id)).size !== hires.length) return false;
  for (const h of hires) {
    if (!hireSchema.safeParse(h).success || h.hiredDay > w.day) return false;
    if (!candidates.some((c) => c.id === h.id && c.role === h.role)) return false;
  }
  if (care === undefined) return true;
  if (!care || typeof care !== 'object' || Array.isArray(care)) return false;
  // 载入时需先确认排期可读，再检查休整、离职与占用是否冲突。
  const lists = [w.people, w.projects, ...(w.market ? [w.market.contracts, w.market.offers] : [])];
  if (lists.some((list) => !Array.isArray(list) || list.some((row) => !row))) return false;
  if (w.projects.some((p) => p.workerIds !== undefined && !Array.isArray(p.workerIds)))
    return false;
  const managers = new Set(departments.map((role) => supervisor(w, role).id));
  // 停业后不再开新的一天，员工记录已经包含停业当天的劳动和答复期限。
  const settledThrough = w.closed ? w.day : w.day - 1;
  for (const [id, record] of Object.entries(care)) {
    if (!careSchema.safeParse(record).success) return false;
    const hire = hires.find((h) => h.id === id);
    const { daysWorked, resting, raisedDay, raiseDue, leaving, leftDay } = record;
    const start = hire?.hiredDay ?? 1;
    const firstDeadline = start + reviewDays + responseDays - 1;
    if (!hire && (!managers.has(id) || raisedDay || raiseDue || leaving || leftDay)) return false;
    if (daysWorked > (leftDay ?? w.day) - start + 1) return false;
    if (raisedDay && (raisedDay < start || raisedDay > w.day)) return false;
    if (
      raiseDue &&
      (raiseDue < firstDeadline ||
        raiseDue <= settledThrough ||
        raiseDue > settledThrough + responseDays)
    )
      return false;
    if ((raiseDue || leaving || leftDay) && daysWorked < reviewDays) return false;
    if (leaving && settledThrough < firstDeadline) return false;
    if (leftDay && (leftDay < firstDeadline || leftDay > w.day)) return false;
    if ([raisedDay, raiseDue, leaving, leftDay].filter(Boolean).length > 1) return false;
    const work = assignment(w, id);
    if (resting && (work || leaving || leftDay || w.closed)) return false;
    if ((leftDay && work) || (leaving && !work)) return false;
  }
  return true;
}
