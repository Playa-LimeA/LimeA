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

export interface Staffing {
  /** 只保存入职时确定的待遇和能力，不把员工变成额外的模型席位。 */
  hires: (Candidate & { hiredDay: number })[];
}

export interface Worker extends Candidate {
  hiredDay?: number;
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
  if (!w.staffing || !department) return [];
  const members = [supervisor(w, department), ...w.staffing.hires.filter((h) => h.role === role)];
  return members.map((member) => {
    const work = assignment(w, member.id);
    return { ...member, ...(work && { assignment: work }) };
  });
}

/** 验收固定占用一天，其余工作可分摊。 */
export function productionDays(base: number, ability: number) {
  return 1 + Math.ceil(((base - 1) * 100) / ability);
}

export function validStaffing(w: World) {
  const hires = w.staffing?.hires;
  if (!Array.isArray(hires) || new Set(hires.map((h) => h?.id)).size !== hires.length) return false;
  return hires.every((h) => {
    const candidate = candidates.find((c) => c.id === h?.id);
    return (
      candidate &&
      h.role === candidate.role &&
      typeof h.name === 'string' &&
      Number.isSafeInteger(h.ability) &&
      h.ability > 0 &&
      Number.isSafeInteger(h.dailyWage) &&
      h.dailyWage > 0 &&
      Number.isInteger(h.hiredDay) &&
      h.hiredDay >= 1 &&
      h.hiredDay <= w.day
    );
  });
}
