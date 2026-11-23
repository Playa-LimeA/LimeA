import { createStore, get, update } from 'idb-keyval';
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
const companySchema = profileSchema.extend({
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

export async function loadCompany() {
  if (snapshot.failed) publish({ company: undefined, failed: false });
  const before = snapshot;
  try {
    const stored = await get<unknown>(key, store);
    const company = stored === undefined ? null : companySchema.parse(stored);
    if (snapshot === before) publish({ company, failed: false });
  } catch {
    if (snapshot === before) publish({ company: undefined, failed: true });
  }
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
  let saved!: TeamCompany;
  await update<unknown>(
    key,
    (stored) => {
      saved = change(stored === undefined ? null : companySchema.parse(stored));
      return saved;
    },
    store,
  );
  publish({ company: saved, failed: false });
}

export function saveCompanyProfile(profile: CompanyProfile, creating: boolean) {
  return changeCompany((previous) => {
    if (creating && previous) return previous;
    const details = profileSchema.parse(profile);
    const memberIds = previous?.memberIds ?? [];
    if (details.assistantMemberId && !memberIds.includes(details.assistantMemberId))
      throw new Error('Assistant must be a company member');
    return { ...details, memberIds, departments: previous?.departments ?? [] };
  });
}

export function inviteToCompany(ids: string[]) {
  return changeCompany((previous) => {
    if (!previous) throw new Error('Company unavailable');
    return { ...previous, memberIds: [...new Set([...previous.memberIds, ...ids])] };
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
