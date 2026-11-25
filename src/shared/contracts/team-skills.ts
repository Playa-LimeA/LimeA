import { z } from 'zod';
import { skillNameSchema } from './skills.ts';

export const teamSkillNameSchema = skillNameSchema;
export const teamSkillInstallInputSchema = z.object({ name: teamSkillNameSchema }).strict();
export const teamSkillInstallResultSchema = z
  .object({
    type: z.literal('team-skill-install'),
    name: teamSkillNameSchema,
    status: z.enum(['installed', 'already-installed', 'not-authorized', 'unavailable']),
  })
  .strict();

export interface TeamSkillBinding {
  name: string;
  source: 'official' | 'user';
  digest: string;
}

export type TeamSkillInstallResult = z.infer<typeof teamSkillInstallResultSchema>;

export function teamSkillReceipt(name: string) {
  return { type: 'team-skill-receipt', name, reloadRequired: true };
}
