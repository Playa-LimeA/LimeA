import { createStore, get, set } from 'idb-keyval';
import { useSyncExternalStore } from 'react';
import { z } from 'zod';
import type { DesktopApi } from '../../../../shared/contracts/app';
import {
  teamGroupNameLimit,
  type TeamGroupDepartment,
} from '../../../../shared/contracts/team-group';

const image = z.string().startsWith('data:image/webp;base64,').nullable();
const profileSchema = z.object({
  name: z.string().trim().min(1).max(80),
  icon: image,
  cover: image,
  assistantMemberId: z.string().min(1).nullable().default(null),
});
const legacyDepartmentSchema = z.object({
  id: z.string().startsWith('room:'),
  name: z.string().trim().min(1),
  memberIds: z.array(z.string()),
  createdAt: z.number(),
});
export const maxDepartmentNameLength = teamGroupNameLimit;
export type TeamDepartment = TeamGroupDepartment;
export const maxMemberPositionTitleLength = 80;
const memberPositionSchema = z.object({
  title: z.string().trim().max(maxMemberPositionTitleLength),
  prompt: z.string().trim(),
});
export type MemberPosition = z.infer<typeof memberPositionSchema>;

const companySchema = profileSchema.extend({
  memberPositions: z.record(z.string(), memberPositionSchema).default({}),
  memberIds: z.array(z.string()),
});
export type CompanyProfile = z.infer<typeof profileSchema>;
export type TeamCompany = z.infer<typeof companySchema> & { departments: TeamDepartment[] };

const store = createStore('limea-team-preview', 'companies');
const key = 'company';

type CompanySnapshot = {
  company: TeamCompany | null | undefined;
  failed: boolean;
  departmentsFailed: boolean;
};
let snapshot: CompanySnapshot = { company: undefined, failed: false, departmentsFailed: false };
const listeners = new Set<() => void>();
let departmentsInitialized = false;
let unsubscribeGroup: (() => void) | undefined;

function publish(next: CompanySnapshot) {
  snapshot = next;
  for (const listener of listeners) listener();
}

// 同一台设备的窗口共享公司资料。先保存助理变更意图，后台确认后再清除，
// 避免两次存储之间退出导致资料与名册永久分歧。
const storedCompany = companySchema.extend({
  departments: z.array(legacyDepartmentSchema).default([]),
  pendingAssistantMemberId: z.string().nullable().optional(),
});
const companyLock = 'limea-team-company-settings';
type TeamGroupRequest = Parameters<DesktopApi['teamGroup']>[0];
function teamRoster(
  input: import('../../../../shared/contracts/team-messaging').TeamRosterRequest,
) {
  if (!window.limea) throw new Error('Desktop bridge unavailable');
  return window.limea.teamRoster(input);
}

async function teamDepartments(input: TeamGroupRequest) {
  if (!window.limea) throw new Error('Desktop bridge unavailable');
  const result = await window.limea.teamGroup(input);
  if (result.kind !== 'departments') throw new Error('Company departments unavailable');
  return result;
}

async function readCompany() {
  const value = await get<unknown>(key, store);
  if (value === undefined) return null;
  const {
    pendingAssistantMemberId,
    departments: legacyDepartments,
    ...local
  } = storedCompany.parse(value);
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
    await set(key, { ...local, ...roster, departments: legacyDepartments }, store);
  }
  const result = await teamDepartments(
    departmentsInitialized ? { op: 'list' } : { op: 'initialize', departments: legacyDepartments },
  ).catch(() => undefined);
  if (result) departmentsInitialized = true;
  return {
    company: {
      ...local,
      ...roster,
      departments: result?.departments ?? snapshot.company?.departments ?? [],
    },
    legacyDepartments,
    departmentsFailed: !result,
  };
}

export async function loadCompany({ preserveOnFailure = false } = {}) {
  if (snapshot.failed) publish({ ...snapshot, failed: false });
  return navigator.locks.request(companyLock, async () => {
    try {
      const result = await readCompany();
      publish({
        company: result?.company ?? null,
        failed: false,
        departmentsFailed: result?.departmentsFailed ?? false,
      });
      return result?.company ?? null;
    } catch {
      if (!preserveOnFailure || !snapshot.company)
        publish({ company: undefined, failed: true, departmentsFailed: false });
      return undefined;
    }
  });
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) {
    unsubscribeGroup = window.limea?.onTeamGroupChanged((change) => {
      if (change.departments) void loadCompany({ preserveOnFailure: true });
    });
    void loadCompany();
  }
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      unsubscribeGroup?.();
      unsubscribeGroup = undefined;
    }
  };
}

export function useTeamCompany() {
  return useSyncExternalStore(subscribe, () => snapshot);
}

async function changeCompany(change: (previous: TeamCompany | null) => TeamCompany) {
  await navigator.locks.request(companyLock, async () => {
    const result = await readCompany();
    const previous = result?.company ?? null;
    const next = change(previous);
    if (next.assistantMemberId && !next.memberIds.includes(next.assistantMemberId))
      throw new Error('Assistant must be a company member');
    const local = { ...companySchema.parse(next), departments: result?.legacyDepartments ?? [] };
    const changingAssistant = previous && next.assistantMemberId !== previous.assistantMemberId;
    await set(
      key,
      changingAssistant ? { ...local, pendingAssistantMemberId: next.assistantMemberId } : local,
      store,
    );
    if (!previous || changingAssistant) {
      const updated = await readCompany();
      publish({
        company: updated?.company ?? null,
        failed: false,
        departmentsFailed: updated?.departmentsFailed ?? false,
      });
      return;
    }
    publish({
      company: next,
      failed: false,
      departmentsFailed: result?.departmentsFailed ?? false,
    });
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
    publish({
      company: { ...previous.company, ...roster },
      failed: false,
      departmentsFailed: previous.departmentsFailed,
    });
  });
}

function changeDepartment(input: TeamGroupRequest) {
  return navigator.locks.request(companyLock, async () => {
    const department = await teamDepartments(input);
    if (snapshot.company)
      publish({
        company: { ...snapshot.company, departments: department.departments },
        failed: false,
        departmentsFailed: false,
      });
    return department;
  });
}

export async function createCompanyDepartment(name: string, memberIds: string[]) {
  const result = await changeDepartment({ op: 'create', name, memberIds });
  if (!result.createdRoomId) throw new Error('Created department identifier unavailable');
  return result.createdRoomId;
}

export function renameCompanyDepartment(id: string, name: string) {
  return changeDepartment({ op: 'rename', roomId: id, name });
}

export function addDepartmentMembers(id: string, memberIds: string[]) {
  return changeDepartment({ op: 'addMembers', roomId: id, memberIds });
}

export function removeDepartmentMember(id: string, memberId: string) {
  return changeDepartment({ op: 'removeMember', roomId: id, memberId });
}
