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
const companySchema = profileSchema.extend({ memberIds: z.array(z.string()) });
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
    return { ...details, memberIds };
  });
}

export function inviteToCompany(ids: string[]) {
  return changeCompany((previous) => {
    if (!previous) throw new Error('Company unavailable');
    return { ...previous, memberIds: [...new Set([...previous.memberIds, ...ids])] };
  });
}
