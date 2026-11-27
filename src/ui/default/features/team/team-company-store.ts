import { createStore, get, set } from 'idb-keyval';
import { useSyncExternalStore } from 'react';
import { z } from 'zod';

const image = z.string().startsWith('data:image/webp;base64,').nullable();
const profileSchema = z.object({
  name: z.string().trim().min(1).max(80),
  icon: image,
  cover: image,
  assistantMemberId: z.string().min(1).nullable().default(null),
});
const departmentSchema = z.object({
  id: z.string().startsWith('room:'),
  name: z.string().trim().min(1),
  memberIds: z.array(z.string()),
  createdAt: z.number(),
});
export const maxDepartmentNameLength = 80;
export type TeamDepartment = z.infer<typeof departmentSchema>;
export const maxMemberPositionTitleLength = 80;
const memberPositionSchema = z.object({
  title: z.string().trim().max(maxMemberPositionTitleLength),
  prompt: z.string().trim(),
});
export type MemberPosition = z.infer<typeof memberPositionSchema>;

const companySchema = profileSchema.extend({
  memberPositions: z.record(z.string(), memberPositionSchema).default({}),
  memberIds: z.array(z.string()),
  departments: z.array(departmentSchema).default([]),
});
export type CompanyProfile = z.infer<typeof profileSchema>;
export type TeamCompany = z.infer<typeof companySchema>;

const store = createStore('limea-team-preview', 'companies');
const key = 'company';

type CompanySnapshot = { company: TeamCompany | null | undefined; failed: boolean };
let snapshot: CompanySnapshot = { company: undefined, failed: false };
const listeners = new Set<() => void>();

function publish(next: CompanySnapshot) {
  snapshot = next;
  for (const listener of listeners) listener();
}

// 同一台设备的窗口共享公司资料。先保存助理变更意图，后台确认后再清除，
// 避免两次存储之间退出导致资料与名册永久分歧。
const storedCompany = companySchema.extend({
  pendingAssistantMemberId: z.string().nullable().optional(),
});
const companyLock = 'limea-team-company-settings';
function teamRoster(
  input: import('../../../../shared/contracts/team-messaging').TeamRosterRequest,
) {
  if (!window.limea) throw new Error('Desktop bridge unavailable');
  return window.limea.teamRoster(input);
}

async function readCompany() {
  const value = await get<unknown>(key, store);
  if (value === undefined) return null;
  const { pendingAssistantMemberId, ...local } = storedCompany.parse(value);
  let roster = await teamRoster({
    op: 'initialize',
    memberIds: local.memberIds,
    assistantMemberId: local.assistantMemberId,
  });
  if (pendingAssistantMemberId !== undefined) {
    if (roster.assistantMemberId !== pendingAssistantMemberId)
      roster = await teamRoster({
        op: 'assistant',
        assistantMemberId: pendingAssistantMemberId,
      });
    await set(key, { ...local, ...roster }, store);
  }
  return { ...local, ...roster };
}

export async function loadCompany({ preserveOnFailure = false } = {}) {
  if (snapshot.failed) publish({ company: undefined, failed: false });
  return navigator.locks.request(companyLock, async () => {
    try {
      const company = await readCompany();
      publish({ company, failed: false });
      return company;
    } catch {
      if (!preserveOnFailure || !snapshot.company) publish({ company: undefined, failed: true });
      return undefined;
    }
  });
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) void loadCompany();
  return () => {
    listeners.delete(listener);
  };
}

export function useTeamCompany() {
  return useSyncExternalStore(subscribe, () => snapshot);
}

async function changeCompany(change: (previous: TeamCompany | null) => TeamCompany) {
  await navigator.locks.request(companyLock, async () => {
    const previous = await readCompany();
    const next = change(previous);
    if (next.assistantMemberId && !next.memberIds.includes(next.assistantMemberId))
      throw new Error('Assistant must be a company member');
    if (previous && next.assistantMemberId !== previous.assistantMemberId) {
      await set(key, { ...next, pendingAssistantMemberId: next.assistantMemberId }, store);
      publish({ company: await readCompany(), failed: false });
    } else {
      await set(key, next, store);
      publish({ company: previous ? next : await readCompany(), failed: false });
    }
  });
}

export function saveCompanyProfile(profile: CompanyProfile, creating: boolean) {
  const details = profileSchema.parse(profile);
  return changeCompany((previous) => {
    if (creating && previous) return previous;
    if (!creating && !previous) throw new Error('Company unavailable');
    return {
      ...details,
      memberIds: previous?.memberIds ?? [],
      memberPositions: previous?.memberPositions ?? {},
      departments: previous?.departments ?? [],
    };
  });
}

export function saveCompanyMemberPosition(memberId: string, position: MemberPosition) {
  const next = memberPositionSchema.parse(position);
  return changeCompany((company) => {
    if (!company?.memberIds.includes(memberId)) throw new Error('Company member unavailable');
    if (company.assistantMemberId === memberId)
      throw new Error('The current assistant has a fixed position');
    const memberPositions = { ...company.memberPositions, [memberId]: next };
    if (!next.title && !next.prompt) delete memberPositions[memberId];
    return { ...company, memberPositions };
  });
}

export async function inviteToCompany(ids: string[]) {
  await navigator.locks.request(companyLock, async () => {
    const previous = await readCompany();
    if (!previous) throw new Error('Company unavailable');
    const roster = await teamRoster({ op: 'invite', memberIds: ids });
    publish({ company: { ...previous, ...roster }, failed: false });
  });
}

export async function createCompanyDepartment(name: string, ids: string[]) {
  const department = departmentSchema.parse({
    id: 'room:' + crypto.randomUUID(),
    name,
    memberIds: [...new Set(ids)],
    createdAt: Date.now(),
  });
  if (department.memberIds.length < 2)
    throw new Error('Creating a department requires two members');
  await changeCompany((previous) => {
    if (!previous || !department.memberIds.every((id) => previous.memberIds.includes(id)))
      throw new Error('Department participants must be company members');
    return { ...previous, departments: [department, ...previous.departments] };
  });
  return department.id;
}

function changeDepartment(
  id: string,
  change: (department: TeamDepartment, company: TeamCompany) => TeamDepartment,
) {
  return changeCompany((company) => {
    if (!company?.departments.some((department) => department.id === id))
      throw new Error('Department unavailable');
    return {
      ...company,
      departments: company.departments.map((department) =>
        department.id === id ? change(department, company) : department,
      ),
    };
  });
}

export function renameCompanyDepartment(id: string, name: string) {
  const newName = departmentSchema.shape.name.max(maxDepartmentNameLength).parse(name);
  return changeDepartment(id, (department) => ({ ...department, name: newName }));
}

export function addDepartmentMembers(id: string, memberIds: string[]) {
  return changeDepartment(id, (department, company) => {
    if (!memberIds.every((memberId) => company.memberIds.includes(memberId)))
      throw new Error('Department participants must be company members');
    return { ...department, memberIds: [...new Set([...department.memberIds, ...memberIds])] };
  });
}

export function removeDepartmentMember(id: string, memberId: string) {
  return changeDepartment(id, (department) => ({
    ...department,
    memberIds: department.memberIds.filter((current) => current !== memberId),
  }));
}
