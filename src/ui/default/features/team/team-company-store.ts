import { createStore, get, update } from 'idb-keyval';
import { z } from 'zod';

const image = z.string().startsWith('data:image/webp;base64,').nullable();
const profileSchema = z.object({
  name: z.string().trim().min(1).max(80),
  icon: image,
  cover: image,
});
const companySchema = profileSchema.extend({ memberIds: z.array(z.string()) });
export type CompanyProfile = z.infer<typeof profileSchema>;
export type TeamCompany = z.infer<typeof companySchema>;

const store = createStore('limea-team-preview', 'companies');
const key = 'company';

export async function readCompany(): Promise<TeamCompany | null> {
  const stored = await get<unknown>(key, store);
  return stored === undefined ? null : companySchema.parse(stored);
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
  return saved;
}

export function saveCompanyProfile(profile: CompanyProfile, creating: boolean) {
  return changeCompany((previous) => {
    if (creating && previous) return previous;
    return { ...profileSchema.parse(profile), memberIds: previous?.memberIds ?? [] };
  });
}

export function inviteToCompany(ids: string[]) {
  return changeCompany((previous) => {
    if (!previous) throw new Error('Company unavailable');
    return { ...previous, memberIds: [...new Set([...previous.memberIds, ...ids])] };
  });
}
