import { z } from 'zod';
import { skillIdentitySchema } from '../skills.ts';
import type { ToolPromptLanguage } from './tool-prompt-language.ts';

const MAX_SKILL_RESOURCE_NAME_LENGTH = 256;

export const skillResourceNameSchema = z
  .string()
  .min(1)
  .max(MAX_SKILL_RESOURCE_NAME_LENGTH)
  .refine(
    (value) => value !== '.' && value !== '..' && !value.includes('/') && !value.includes('\\'),
    '技能资源名不能包含路径分隔符',
  );

export type SkillReference = { directory?: 'references' | 'scripts'; fileName: string };

export function parseSkillReference(input: string): SkillReference | undefined {
  const separator = input.indexOf('/');
  const fileName = input.slice(separator + 1);
  if (!skillResourceNameSchema.safeParse(fileName).success) return undefined;
  if (separator === -1) return { fileName };
  const directory = input.slice(0, separator);
  if (directory === 'references' || directory === 'scripts') return { directory, fileName };
  return undefined;
}

const skillReferenceInputSchema = z
  .string()
  .min(1)
  .max(MAX_SKILL_RESOURCE_NAME_LENGTH + 'references/'.length)
  .refine((value) => parseSkillReference(value) !== undefined, '无效的技能资源引用');

export function skillInputSchemaForLanguage(
  language: ToolPromptLanguage,
  mode: 'work' | 'team' = 'work',
) {
  const names =
    mode === 'team'
      ? {
          'en-US': 'Exact name from the role’s installed skills catalog',
          'zh-CN': '该角色已安装技能目录中的精确名称',
        }
      : {
          'en-US': 'Exact full skill identifier, including the plugin-id prefix when present',
          'zh-CN': '技能的完整标识，包括名称中已有的插件标识前缀',
        };
  const references = {
    'en-US': 'A bare file name, references/<file name>, or scripts/<file name>',
    'zh-CN': '裸文件名、references/文件名或 scripts/文件名',
  };
  return z
    .object({
      name: skillIdentitySchema.describe(names[language]),
      reference: skillReferenceInputSchema.optional().describe(references[language]),
    })
    .strict();
}

export const skillInputSchema = skillInputSchemaForLanguage('en-US');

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
    directory: z.string().min(1).max(4096).optional(),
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
