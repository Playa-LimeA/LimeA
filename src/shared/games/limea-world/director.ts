import { z } from 'zod';
import type { Judgement } from './judgements.ts';

export const worldModelSchema = z.strictObject({
  profileId: z.string().trim().min(1).max(128),
  offeringId: z.string().trim().min(1).max(256),
});
const count = z.number().int().min(0).max(120);
export const totalCalls = 120;
export const dailyReviews = 3;
const limits = z
  .strictObject({ team: count, world: count, site: count })
  .refine((q) => q.team + q.world + q.site === totalCalls);
export const directorCommand = z.strictObject({
  kind: z.literal('director'),
  model: worldModelSchema.nullable(),
  limits,
});
export type DirectorCommand = z.infer<typeof directorCommand>;
export type Quota = DirectorCommand['limits'];
export type Usage = Quota & { today: number };
export type Director = {
  model: DirectorCommand['model'];
  label: string;
  limits: Quota;
  judgements: Judgement[];
};
export function initialDirector(model: Director['model'] = null, label = ''): Director {
  return { model, label, limits: { team: 60, world: 45, site: 15 }, judgements: [] };
}
