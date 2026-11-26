import { z } from 'zod';
import { skillNameSchema } from './skills.ts';
import { teamMemberId } from './team-messaging.ts';

export const teamSkillNameSchema = skillNameSchema;
export const teamSkillPageSize = 10;
export const teamSkillListInputSchema = z
  .object({
    query: z
      .string()
      .trim()
      .min(1)
      .max(128)
      .optional()
      .describe('Search local skill names or descriptions'),
    offset: z
      .number()
      .int()
      .nonnegative()
      .optional()
      .describe('Next offset from the previous result'),
  })
  .strict();
export const teamSkillListResultSchema = z
  .object({
    type: z.literal('team-skill-list'),
    skills: z
      .array(
        z
          .object({
            name: teamSkillNameSchema,
            description: z.string().max(1024),
            source: z.enum(['official', 'user']),
            installed: z.boolean(),
          })
          .strict(),
      )
      .max(teamSkillPageSize),
    nextOffset: z.number().int().positive().nullable(),
  })
  .strict();
export type TeamSkillListInput = z.infer<typeof teamSkillListInputSchema>;
export type TeamSkillListResult = z.infer<typeof teamSkillListResultSchema>;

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

export function githubSkillLink(value: string) {
  const rawPath = /^https:\/\/github\.com\/([^?#<>]+)$/iu.exec(value)?.[1];
  if (!rawPath || value.length > 1000 || /\s/u.test(value)) return null;
  try {
    const segments = rawPath.replace(/\/$/, '').split('/').map(decodeURIComponent);
    if (
      segments.some(
        (part) =>
          !part ||
          /[/\\]/u.test(part) ||
          [...part].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127) ||
          part === '.' ||
          part === '..',
      )
    )
      return null;
    const [owner, repository, kind, ref, ...parts] = segments;
    if (
      !owner ||
      !repository ||
      !/^[a-z0-9][a-z0-9-]{0,38}$/i.test(owner) ||
      !/^[a-z0-9_.-]{1,100}$/i.test(repository)
    )
      return null;
    if (segments.length === 2)
      return {
        owner: owner.toLowerCase(),
        repository: repository.toLowerCase(),
        ref: undefined,
        directory: '',
      };
    if (!ref || !/^[a-z0-9][a-z0-9_.-]{0,127}$/i.test(ref)) return null;
    if (kind === 'blob' && parts.at(-1) === 'SKILL.md') parts.pop();
    else if (kind !== 'tree') return null;
    return {
      owner: owner.toLowerCase(),
      repository: repository.toLowerCase(),
      ref,
      directory: parts.join('/'),
    };
  } catch {
    return null;
  }
}

export function githubSkillDraftUrl(text: string): string | null {
  const link = text.trim().replace(/^(?:(?:安装(?:外部)?技能|install(?: github)? skill)\s+)/i, '');
  const url = /^<([^<>]+)>$/u.exec(link)?.[1] ?? link;
  return githubSkillLink(url) ? url : null;
}

export const previewGithubSkillSchema = z
  .object({
    characterId: teamMemberId,
    url: z
      .string()
      .max(1000)
      .refine((url) => githubSkillLink(url) !== null),
  })
  .strict();
export const confirmGithubSkillSchema = z.object({ approvalId: z.string().uuid() }).strict();
export type PreviewGithubSkillInput = z.infer<typeof previewGithubSkillSchema>;
export type ConfirmGithubSkillInput = z.infer<typeof confirmGithubSkillSchema>;

export type TeamGithubSkillPreview =
  | { status: 'ready'; approvalId: string; name: string; source: string; commit: string }
  | { status: 'conflict' | 'busy' | 'unavailable' };
export type TeamGithubSkillInstall =
  'installed' | 'already-installed' | 'conflict' | 'imported' | 'busy' | 'expired' | 'unavailable';
