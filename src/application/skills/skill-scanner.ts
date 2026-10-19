/** Pure SKILL.md parsing plus one-level filesystem discovery for local skills. */

import { lstat, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import {
  MAX_SKILL_DESCRIPTION_LENGTH,
  MAX_SKILL_FILE_BYTES,
  MAX_SKILL_NAME_LENGTH,
  MAX_SKILL_RESOURCES,
  SKILL_NAME_PATTERN,
} from './limits.ts';
import {
  SkillParseError,
  type ParsedSkill,
  type SkillRecord,
  type SkillScanResult,
  type SkillScanWarning,
  type SkillSource,
} from './types.ts';

const SKILL_FILE_NAME = 'SKILL.md';

/**
 * Parse one SKILL.md document. The returned body excludes frontmatter.
 * Unknown frontmatter fields are tolerated; malformed core fields fail the whole skill.
 */
export function parseSkillDocument(raw: string): ParsedSkill {
  const text = raw.replace(/^\uFEFF/, '');
  const firstLineEnd = text.indexOf('\n');
  if (firstLineEnd < 0) throw missingFrontmatter();
  const firstLine = text.slice(0, firstLineEnd).replace(/\r$/, '');
  if (firstLine !== '---') throw missingFrontmatter();
  const frontmatterStart = firstLineEnd + 1;
  const closing = findClosingFence(text, frontmatterStart);
  if (!closing) throw missingFrontmatter();

  let data: unknown;
  try {
    data = parseYaml(text.slice(frontmatterStart, closing.start));
  } catch (error) {
    throw new SkillParseError(
      'skill-frontmatter-invalid',
      `SKILL.md frontmatter is not valid YAML: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!isRecord(data)) throw invalidFrontmatter();

  const name = requiredString(data, 'name', 'skill-name-invalid');
  if (!SKILL_NAME_PATTERN.test(name) || name.length > MAX_SKILL_NAME_LENGTH)
    throw new SkillParseError(
      'skill-name-invalid',
      `skill name must be kebab-case and at most ${MAX_SKILL_NAME_LENGTH} characters`,
    );

  const description = requiredString(data, 'description', 'skill-description-missing');
  if (description.length > MAX_SKILL_DESCRIPTION_LENGTH)
    throw new SkillParseError(
      'skill-description-too-long',
      `skill description must be at most ${MAX_SKILL_DESCRIPTION_LENGTH} characters`,
    );

  const versionValue = data['version'];
  const version =
    typeof versionValue === 'string' && versionValue.trim() ? versionValue.trim() : undefined;

  const disableModelInvocation = optionalBoolean(data, 'disable-model-invocation');
  const userInvocable = optionalBoolean(data, 'user-invocable');
  const body = text.slice(closing.bodyStart).trim();
  if (!body) throw new SkillParseError('skill-body-missing', 'SKILL.md body is empty');

  return {
    name,
    description,
    ...(version ? { version } : {}),
    body,
    modelInvocable: disableModelInvocation !== true,
    userInvocable: userInvocable !== false,
  };
}

/** Scan direct child directories of one skill root. Depth is intentionally one. */
export async function scanSkillRoot(root: string, source: SkillSource): Promise<SkillScanResult> {
  const warnings: SkillScanWarning[] = [];
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch (error) {
    if (isAbsentPathError(error)) return { skills: [], warnings };
    throw error;
  }

  const skills: SkillRecord[] = [];
  const names = new Map<string, string>();
  const directories = entries
    .filter((entry) => !entry.name.startsWith('.'))
    .sort((left, right) => compareNames(left.name, right.name));

  for (const entry of directories) {
    const directory = join(root, entry.name);
    if (entry.isSymbolicLink()) {
      warnings.push({
        path: directory,
        code: 'skill-directory-symlink-skipped',
        message: 'symbolic-link skill directories are not discovered',
      });
      continue;
    }
    if (!entry.isDirectory()) continue;

    const result = await inspectSkillDirectory(directory, source);
    if ('warning' in result) {
      warnings.push(result.warning);
      continue;
    }
    const previous = names.get(result.skill.name);
    if (previous) {
      warnings.push({
        path: directory,
        code: 'skill-name-duplicate',
        message: `skill name "${result.skill.name}" is already provided by another directory`,
      });
      continue;
    }
    names.set(result.skill.name, directory);
    skills.push(result.skill);
  }

  return { skills: skills.sort((left, right) => compareNames(left.name, right.name)), warnings };
}

/** Merge discovery groups in precedence order; later groups win duplicate names. */
export function mergeSkillRecords(groups: ReadonlyArray<readonly SkillRecord[]>): SkillRecord[] {
  const byName = new Map<string, SkillRecord>();
  for (const group of groups) for (const skill of group) byName.set(skill.name, skill);
  return [...byName.values()].sort((left, right) => compareNames(left.name, right.name));
}

function compareNames(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export async function inspectSkillDirectory(
  directory: string,
  source: SkillSource,
): Promise<{ skill: SkillRecord } | { warning: SkillScanWarning }> {
  const skillFilePath = join(directory, SKILL_FILE_NAME);
  let file;
  try {
    file = await lstat(skillFilePath);
  } catch (error) {
    if (!isAbsentPathError(error)) throw error;
    return {
      warning: {
        path: directory,
        code: 'skill-file-missing',
        message: 'skill directory has no SKILL.md',
      },
    };
  }
  if (file.isSymbolicLink())
    return {
      warning: {
        path: skillFilePath,
        code: 'skill-file-symlink-skipped',
        message: 'symbolic-link SKILL.md is not discovered',
      },
    };
  if (!file.isFile())
    return {
      warning: {
        path: skillFilePath,
        code: 'skill-file-unreadable',
        message: 'SKILL.md is not a regular file',
      },
    };
  if (file.size > MAX_SKILL_FILE_BYTES)
    return {
      warning: {
        path: skillFilePath,
        code: 'skill-file-too-large',
        message: `SKILL.md exceeds ${MAX_SKILL_FILE_BYTES} bytes`,
      },
    };

  let raw: string;
  try {
    raw = await readFile(skillFilePath, 'utf8');
  } catch {
    return {
      warning: {
        path: skillFilePath,
        code: 'skill-file-unreadable',
        message: 'SKILL.md could not be read as UTF-8',
      },
    };
  }

  let parsed: ParsedSkill;
  try {
    parsed = parseSkillDocument(raw);
  } catch (error) {
    if (!(error instanceof SkillParseError)) throw error;
    return {
      warning: { path: skillFilePath, code: error.code, message: error.message },
    };
  }

  return {
    skill: {
      name: parsed.name,
      description: parsed.description,
      ...(parsed.version ? { version: parsed.version } : {}),
      source,
      directory,
      skillFilePath,
      references: await listResourceNames(join(directory, 'references')),
      scripts: await listResourceNames(join(directory, 'scripts')),
      assets: await listResourceNames(join(directory, 'assets')),
      modelInvocable: parsed.modelInvocable,
      userInvocable: parsed.userInvocable,
    },
  };
}

export async function listResourceNames(
  directory: string,
  limit = MAX_SKILL_RESOURCES,
): Promise<string[]> {
  try {
    const info = await lstat(directory);
    if (!info.isDirectory()) return [];
    const entries = await readdir(directory, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isFile() && !entry.name.startsWith('.'))
      .map((entry) => entry.name)
      .sort(compareNames)
      .slice(0, limit);
  } catch (error) {
    if (!isAbsentPathError(error)) console.warn('[LimeA] 技能资源目录读取失败', directory, error);
    return [];
  }
}

function findClosingFence(
  raw: string,
  start: number,
): { start: number; bodyStart: number } | undefined {
  let lineStart = start;
  while (lineStart <= raw.length) {
    const nextNewline = raw.indexOf('\n', lineStart);
    const lineEnd = nextNewline < 0 ? raw.length : nextNewline;
    const line = raw.slice(lineStart, lineEnd).replace(/\r$/, '');
    if (line === '---')
      return { start: lineStart, bodyStart: nextNewline < 0 ? raw.length : nextNewline + 1 };
    if (nextNewline < 0) return undefined;
    lineStart = nextNewline + 1;
  }
  return undefined;
}

function requiredString(
  data: Record<string, unknown>,
  key: string,
  code: 'skill-name-invalid' | 'skill-description-missing',
): string {
  const value = data[key];
  if (typeof value !== 'string' || !value.trim())
    throw new SkillParseError(code, `SKILL.md frontmatter requires a non-empty ${key}`);
  return value.trim();
}

function optionalBoolean(data: Record<string, unknown>, key: string): boolean | undefined {
  if (!Object.hasOwn(data, key)) return undefined;
  const value = data[key];
  if (typeof value === 'boolean') return value;
  if (value === 1) return true;
  if (value === 0) return false;
  if (typeof value === 'string') {
    switch (value.toLowerCase()) {
      case 'true':
      case 'yes':
      case 'on':
        return true;
      case 'false':
      case 'no':
      case 'off':
        return false;
    }
  }
  throw new SkillParseError(
    'skill-frontmatter-invalid',
    `SKILL.md frontmatter field ${key} must be a boolean`,
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isAbsentPathError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error.code === 'ENOENT' || error.code === 'ENOTDIR')
  );
}

function missingFrontmatter(): SkillParseError {
  return new SkillParseError(
    'skill-frontmatter-missing',
    'SKILL.md must start with a YAML frontmatter fence and close it with ---',
  );
}

function invalidFrontmatter(): SkillParseError {
  return new SkillParseError('skill-frontmatter-invalid', 'SKILL.md frontmatter must be an object');
}
