import { z } from 'zod';

export const skillNamePattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export const skillNameSchema = z.string().min(1).max(64).regex(skillNamePattern);
/** Plugin skills use an owner-qualified identity; local frontmatter stays standard. */
export const skillIdentitySchema = z
  .string()
  .min(1)
  .max(193)
  .refine(
    (value) =>
      (value.length <= 64 && skillNamePattern.test(value)) ||
      /^[a-z0-9][a-z0-9._-]*:[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value),
  );

export const setSkillEnabledInputSchema = z
  .object({ name: skillIdentitySchema, enabled: z.boolean() })
  .strict();
export type SetSkillEnabledInput = z.infer<typeof setSkillEnabledInputSchema>;

export const removeSkillInputSchema = z.object({ name: skillIdentitySchema }).strict();
export type RemoveSkillInput = z.infer<typeof removeSkillInputSchema>;

export type SkillSource = 'official' | 'user' | 'plugin';

/**
 * IPC-visible error codes. Renaming or removing a code is a renderer/plugin
 * contract change; keep the list stable or leave a compatibility alias.
 * `skill-official` replaced the former `skill-builtin`.
 */
export type SkillErrorCode =
  | 'skill-unknown'
  | 'skill-disabled'
  | 'skill-official'
  | 'skill-exists'
  | 'skill-invalid'
  | 'skill-import-too-large'
  | 'skill-symlink'
  | 'skill-reference-invalid'
  | 'skill-stale'
  | 'skill-body-missing';

export class SkillError extends Error {
  readonly code: SkillErrorCode;

  constructor(code: SkillErrorCode, message: string) {
    super(message);
    this.name = 'SkillError';
    this.code = code;
  }
}

/** Renderer-safe skill metadata; absolute paths never cross the bridge. */
export interface SkillView {
  name: string;
  displayName?: string;
  pluginId?: string;
  pluginName?: string;
  description: string;
  version?: string;
  source: SkillSource;
  enabled: boolean;
  modelInvocable: boolean;
  userInvocable: boolean;
  referenceCount: number;
  scriptCount: number;
  assetCount: number;
}

export interface SkillWarningView {
  code: string;
  message: string;
}

export interface SkillSettingsView {
  skills: SkillView[];
  warnings: SkillWarningView[];
}

export interface SkillsApi {
  getSkills(): Promise<SkillSettingsView>;
  setSkillEnabled(input: SetSkillEnabledInput): Promise<SkillSettingsView>;
  importSkill(): Promise<SkillSettingsView | null>;
  removeSkill(input: RemoveSkillInput): Promise<SkillSettingsView>;
  rescanSkills(): Promise<SkillSettingsView>;
  openSkillsFolder(): Promise<void>;
}
