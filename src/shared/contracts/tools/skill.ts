import { z } from 'zod';
import { skillIdentitySchema } from '../skills.ts';

export const skillResourceNameSchema = z
  .string()
  .min(1)
  .max(256)
  .refine(
    (value) => value !== '.' && value !== '..' && !value.includes('/') && !value.includes('\\'),
    '技能资源名不能包含路径分隔符',
  );

export const skillInputSchema = z
  .object({
    name: skillIdentitySchema,
    reference: skillResourceNameSchema.optional(),
  })
  .strict();

export type SkillInput = z.infer<typeof skillInputSchema>;

export const skillResultSchema = z
  .object({
    type: z.literal('skill'),
    name: skillIdentitySchema,
    content: z.string(),
    references: z.array(skillResourceNameSchema).max(64),
    scripts: z.array(skillResourceNameSchema).max(64),
    assets: z.array(skillResourceNameSchema).max(64),
    truncated: z.boolean(),
    reference: skillResourceNameSchema.optional(),
  })
  .strict();

export type SkillResult = z.infer<typeof skillResultSchema>;

export type SkillResultSummary = Omit<
  SkillResult,
  'content' | 'references' | 'scripts' | 'assets'
> & {
  referenceCount: number;
  scriptCount: number;
  assetCount: number;
};
