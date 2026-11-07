/** Local skill discovery types. Model-visible and IPC contracts stay in shared. */

export type SkillSource = 'official' | 'user' | 'plugin';

export interface SkillRecord {
  /** Kebab-case identity from SKILL.md frontmatter. */
  name: string;
  localName?: string;
  pluginId?: string;
  pluginName?: string;
  pluginDigest?: string;
  pluginInstallationId?: string;
  description: string;
  version?: string;
  source: SkillSource;
  /** Absolute skill directory; local-only, never sent to the model. */
  directory: string;
  /** Absolute SKILL.md path; local-only, never sent to the model. */
  skillFilePath: string;
  /** Direct children of references/, names only. */
  references: string[];
  /** Direct children of scripts/, names only. */
  scripts: string[];
  /** Direct children of assets/, names only. */
  assets: string[];
  /** Whether the skill may appear in the model catalog and load through Skill. */
  modelInvocable: boolean;
  /** Reserved for future slash/user invocation; no runtime surface in v1. */
  userInvocable: boolean;
}

/** A discovered skill plus its durable enabled state. */
export interface SkillEntry extends SkillRecord {
  enabled: boolean;
}

export interface ParsedSkill {
  name: string;
  description: string;
  version?: string;
  body: string;
  modelInvocable: boolean;
  userInvocable: boolean;
}

export type SkillParseErrorCode =
  | 'skill-frontmatter-missing'
  | 'skill-frontmatter-invalid'
  | 'skill-name-invalid'
  | 'skill-description-missing'
  | 'skill-description-too-long'
  | 'skill-body-missing';

export class SkillParseError extends Error {
  readonly code: SkillParseErrorCode;

  constructor(code: SkillParseErrorCode, message: string) {
    super(message);
    this.name = 'SkillParseError';
    this.code = code;
  }
}

export type SkillScanWarningCode =
  | 'skill-directory-symlink-skipped'
  | 'skill-file-missing'
  | 'skill-file-symlink-skipped'
  | 'skill-file-too-large'
  | 'skill-file-unreadable'
  | 'skill-name-duplicate'
  | 'skill-scan-incomplete'
  | SkillParseErrorCode;

export interface SkillScanWarning {
  path: string;
  code: SkillScanWarningCode;
  message: string;
}

export interface SkillScanResult {
  skills: SkillRecord[];
  warnings: SkillScanWarning[];
}
