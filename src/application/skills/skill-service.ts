import { pluginToolName } from '../../harness/ports/plugin-tool-name.ts';
/** Runtime skill service: scan official/user roots, apply durable toggles, load bodies on demand. */

import { randomUUID } from 'node:crypto';
import { copyFile, lstat, mkdir, readFile, readdir, realpath, rename, rm } from 'node:fs/promises';
import { isAbsolute, join, relative } from 'node:path';
import type { SkillStore } from '../ports/skill-store.ts';
import {
  SkillError,
  type SkillSettingsView,
  type SkillView,
  type SkillWarningView,
} from '../../shared/contracts/skills.ts';
import { parseSkillReference, type SkillReference } from '../../shared/contracts/tools/skill.ts';
import {
  inspectSkillDirectory,
  listResourceNames,
  mergeSkillRecords,
  parseSkillDocument,
  scanSkillRoot,
} from './skill-scanner.ts';
import {
  MAX_SKILL_BODY_BYTES,
  MAX_SKILL_FILE_BYTES,
  MAX_SKILL_IMPORT_BYTES,
  MAX_SKILL_IMPORT_ENTRIES,
  MAX_SKILL_REFERENCE_BYTES,
  MAX_SKILL_RESOURCE_FILE_BYTES,
  MAX_SKILL_RESULT_BYTES,
  MAX_SKILL_RESULT_RESOURCES,
} from './limits.ts';
import {
  SkillParseError,
  type SkillEntry,
  type SkillRecord,
  type SkillScanWarning,
} from './types.ts';
import { scanPluginSkills, skillPreferenceId } from './plugin-skills.ts';
import type { PluginRecord } from '../../shared/contracts/plugin-management.ts';

export interface SkillService {
  readonly userDirectory: string;
  initialize(): Promise<void>;
  refresh(): Promise<void>;
  view(): Promise<SkillSettingsView>;
  snapshot(runId?: string): Promise<readonly SkillEntry[]>;
  teamCandidates(): Promise<readonly SkillEntry[]>;
  findLocalSkill(name: string): Promise<SkillRecord | undefined>;
  release(runId: string): void;
  load(input: { name: string; reference?: string; runId?: string }): Promise<SkillLoadResult>;
  setEnabled(input: { name: string; enabled: boolean }): Promise<SkillSettingsView>;
  import(directory: string, options?: { expectedExternalName: string }): Promise<SkillSettingsView>;
  remove(name: string): Promise<SkillSettingsView>;
}

export interface SkillLoadResult {
  name: string;
  content: string;
  references: string[];
  scripts: string[];
  assets: string[];
  truncated: boolean;
  reference?: string;
}

export function createSkillService(options: {
  store: SkillStore;
  officialDirectory: string;
  userDirectory: string;
  plugins?: () => readonly PluginRecord[];
}): SkillService {
  const snapshots = new Map<string, readonly SkillEntry[]>();
  let initialized = false;
  let scanning: Promise<void> | undefined;
  let skills: SkillEntry[] = [];
  let warnings: SkillScanWarning[] = [];

  const ensure = async (): Promise<void> => {
    if (!initialized) await initialize();
  };

  const initialize = async (): Promise<void> => {
    if (initialized) return;
    try {
      await mkdir(options.userDirectory, { recursive: true });
      await cleanImportTemps(options.userDirectory);
    } catch (error) {
      console.error('[LimeA] 用户技能目录创建失败', error);
      warnings = [
        {
          path: options.userDirectory,
          code: 'skill-scan-incomplete',
          message: '用户技能目录无法创建，本次只读取官方技能',
        },
      ];
    }
    await refresh();
    initialized = true;
  };

  const refresh = async (): Promise<void> => {
    if (scanning) return scanning;
    scanning = scan().finally(() => {
      scanning = undefined;
    });
    return scanning;
  };

  const scan = async (): Promise<void> => {
    let failedPath = options.userDirectory;
    const scanRoot = async (root: string, source: 'official' | 'user') => {
      try {
        return await scanSkillRoot(root, source);
      } catch (error) {
        failedPath = root;
        throw error;
      }
    };
    try {
      const [official, user, preferences, plugin] = await Promise.all([
        scanRoot(options.officialDirectory, 'official'),
        scanRoot(options.userDirectory, 'user'),
        options.store.listSkillPreferences().catch((error: unknown) => {
          failedPath = options.userDirectory;
          throw error;
        }),
        scanPluginSkills(options.plugins?.() ?? []),
      ]);
      const enabled = new Map(preferences.map((item) => [item.skillId, item.enabled]));
      skills = [...mergeSkillRecords([official.skills, user.skills]), ...plugin.skills].map(
        (skill) => ({
          ...skill,
          enabled: enabled.get(skillPreferenceId(skill)) ?? true,
        }),
      );
      warnings = [...official.warnings, ...user.warnings, ...plugin.warnings];
    } catch (error) {
      console.error('[LimeA] 技能扫描失败', error);
      warnings = [
        {
          path: failedPath,
          code: 'skill-scan-incomplete',
          message: '技能扫描未完成，保留上一份可用目录',
        },
      ];
    }
  };

  const find = (name: string): SkillEntry | undefined =>
    skills.find((skill) => skill.name === name);

  const ensureSkill = async (name: string): Promise<SkillEntry> => {
    await ensure();
    let skill = find(name);
    if (!skill) {
      await refresh();
      skill = find(name);
    }
    if (!skill) throw new SkillError('skill-unknown', `未知技能：${name}`);
    return skill;
  };

  const settingsView = (): SkillSettingsView => ({
    skills: skills.map(toView),
    warnings: warnings.map(toWarningView),
  });

  async function localSkills() {
    await ensure();
    const [official, user] = await Promise.all([
      scanSkillRoot(options.officialDirectory, 'official'),
      scanSkillRoot(options.userDirectory, 'user'),
    ]).catch((error: unknown) => {
      console.warn('[LimeA] 角色技能目录扫描失败', error);
      throw new SkillError('skill-stale', '角色技能目录暂时不可用');
    });
    return mergeSkillRecords([official.skills, user.skills]);
  }

  return {
    userDirectory: options.userDirectory,
    initialize,
    refresh,
    async view() {
      await ensure();
      await refresh();
      return settingsView();
    },
    async snapshot(runId) {
      if (runId && snapshots.has(runId)) return snapshots.get(runId)!;
      await ensure();
      await refresh();
      const snapshot = skills.filter((skill) => skill.enabled && skill.modelInvocable);
      if (runId) snapshots.set(runId, snapshot);
      return snapshot;
    },
    async teamCandidates() {
      // The shared settings scan can already be in flight with an older preference snapshot.
      const candidates = await localSkills();
      const disabled = new Set(
        (await options.store.listSkillPreferences())
          .filter((item) => !item.enabled)
          .map((item) => item.skillId),
      );
      return candidates
        .filter((skill) => skill.modelInvocable && !disabled.has(skill.name))
        .map((skill) => ({ ...skill, enabled: true }));
    },
    async findLocalSkill(name) {
      return (await localSkills()).find((skill) => skill.name === name);
    },
    release(runId) {
      snapshots.delete(runId);
    },
    async load(input) {
      const captured = input.runId ? snapshots.get(input.runId) : undefined;
      if (input.runId && !captured) throw new SkillError('skill-stale', '本运行的技能目录已关闭');
      const skill = captured
        ? captured.find((item) => item.name === input.name)
        : await ensureSkill(input.name);
      if (!skill) throw new SkillError('skill-unknown', `本运行未加载此技能：${input.name}`);
      if (
        skill.pluginId &&
        !options
          .plugins?.()
          .some(
            (plugin) =>
              plugin.enabled &&
              !plugin.pendingUpdate &&
              plugin.manifest.id === skill.pluginId &&
              plugin.digest === skill.pluginDigest &&
              plugin.installationId === skill.pluginInstallationId,
          )
      )
        throw new SkillError('skill-stale', '插件已停用或更新，请开始新的任务');
      if (!skill.enabled) throw new SkillError('skill-disabled', `技能已禁用：${input.name}`);
      if (!skill.modelInvocable)
        throw new SkillError('skill-disabled', `技能不可由模型调用：${input.name}`);

      let raw: string;
      try {
        const info = await lstat(skill.skillFilePath);
        if (!info.isFile() || info.size > MAX_SKILL_FILE_BYTES)
          throw new SkillError('skill-stale', `技能文件过大或不是普通文件：${input.name}`);
        raw = await readFile(skill.skillFilePath, 'utf8');
      } catch (error) {
        if (error instanceof SkillError) throw error;
        throw new SkillError('skill-stale', `技能文件不可读：${input.name}`);
      }
      let parsed;
      try {
        parsed = parseSkillDocument(raw);
      } catch (error) {
        const bodyMissing = error instanceof SkillParseError && error.code === 'skill-body-missing';
        throw new SkillError(
          bodyMissing ? 'skill-body-missing' : 'skill-stale',
          `技能内容已变化或不可用：${input.name}`,
        );
      }
      if (parsed.name !== (skill.localName ?? skill.name))
        throw new SkillError('skill-stale', `技能名称已变化：${skill.name}`);

      const resources = await liveResources(skill);
      if (input.reference !== undefined) {
        const reference = parseSkillReference(input.reference);
        if (!reference)
          throw new SkillError('skill-reference-invalid', `未知技能资源：${input.reference}`);
        const content = await readReference(skill, reference);
        return fitResult({
          name: skill.name,
          content: content.text,
          ...resources,
          truncated: content.truncated,
          reference: reference.fileName,
        });
      }

      const manifest = skill.pluginId
        ? options.plugins?.().find((plugin) => plugin.manifest.id === skill.pluginId)?.manifest
        : undefined;
      const mapping =
        manifest && 'tools' in manifest && manifest.tools.length > 0
          ? '\n\nPlugin tool names:\n' +
            manifest.tools
              .map((tool) => `${tool.id}: ${pluginToolName(manifest.id, tool.id)}`)
              .join('\n')
          : '';
      const body = truncateUtf8(parsed.body + mapping, MAX_SKILL_BODY_BYTES);
      return fitResult({
        name: skill.name,
        content: body.text,
        ...resources,
        truncated: body.truncated,
      });
    },
    async setEnabled(input) {
      const skill = await ensureSkill(input.name);
      const preference = await options.store.setSkillEnabled({
        skillId: skillPreferenceId(skill),
        enabled: input.enabled,
      });
      skills = skills.map((item) =>
        item.name === skill.name ? { ...item, enabled: preference.enabled } : item,
      );
      return settingsView();
    },
    async import(directory, importOptions) {
      await ensure();
      await refresh();
      const source = await realpath(directory);
      const info = await lstat(source);
      if (!info.isDirectory()) throw new SkillError('skill-invalid', '只能导入技能目录');
      const inspected = await inspectSkillDirectory(source, 'user');
      if ('warning' in inspected) throw new SkillError('skill-invalid', inspected.warning.message);
      if (importOptions && inspected.skill.name !== importOptions.expectedExternalName)
        throw new SkillError('skill-stale', '技能名称与确认内容不一致');
      if (skills.some((skill) => skill.name === inspected.skill.name && skill.source === 'user'))
        throw new SkillError('skill-exists', `同名用户技能已存在：${inspected.skill.name}`);
      const target = join(options.userDirectory, inspected.skill.name);
      try {
        await lstat(target);
        throw new SkillError('skill-exists', `同名技能已存在：${inspected.skill.name}`);
      } catch (error) {
        if (error instanceof SkillError) throw error;
        if (!isAbsentPathError(error)) throw error;
      }
      // 先复制到隐藏临时目录，成功后再原子改名；失败只清理临时目录，
      // 不能误删检查后由其他导入或用户放进 target 的目录。
      const temporary = join(options.userDirectory, `.${inspected.skill.name}.tmp-${randomUUID()}`);
      try {
        await copySkillTree(source, temporary, { bytes: 0, entries: 0 });
        const copied = await inspectSkillDirectory(temporary, 'user');
        if ('warning' in copied) throw new SkillError('skill-invalid', copied.warning.message);
        if (copied.skill.name !== inspected.skill.name)
          throw new SkillError(
            'skill-stale',
            `技能名称在导入期间发生变化：${inspected.skill.name}`,
          );
        if (
          importOptions &&
          (await localSkills()).some((skill) => skill.name === copied.skill.name)
        )
          throw new SkillError('skill-exists', '同名本地技能已存在');
        try {
          await rename(temporary, target);
        } catch (error) {
          if (await pathExists(target))
            throw new SkillError('skill-exists', `同名技能已存在：${inspected.skill.name}`);
          throw error;
        }
        await refresh();
        return settingsView();
      } catch (error) {
        await rm(temporary, { recursive: true, force: true }).catch(() => {});
        throw error;
      }
    },
    async remove(name) {
      const skill = await ensureSkill(name);
      if (skill.source !== 'user')
        throw new SkillError('skill-official', `官方技能不能删除：${name}`);
      await rm(skill.directory, { recursive: true, force: true });
      await options.store.removeSkillPreference(skill.name);
      await refresh();
      return settingsView();
    },
  };

  async function readReference(
    skill: SkillEntry,
    { directory, fileName }: SkillReference,
  ): Promise<{ text: string; truncated: boolean }> {
    const directories = directory ? [directory] : (['references', 'scripts'] as const);
    for (const resourceDirectory of directories) {
      const directoryPath = join(skill.directory, resourceDirectory);
      try {
        const directoryInfo = await lstat(directoryPath);
        if (!directoryInfo.isDirectory())
          throw new SkillError(
            'skill-reference-invalid',
            `技能资源目录不可读：${resourceDirectory}`,
          );
      } catch (error) {
        if (isAbsentPathError(error)) continue;
        if (error instanceof SkillError) throw error;
        throw new SkillError('skill-reference-invalid', `技能资源目录不可读：${resourceDirectory}`);
      }
      const path = join(directoryPath, fileName);
      let info;
      try {
        info = await lstat(path);
      } catch (error) {
        if (isAbsentPathError(error)) continue;
        throw new SkillError('skill-reference-invalid', `技能资源不可读：${fileName}`);
      }
      if (!info.isFile())
        throw new SkillError('skill-reference-invalid', `技能资源不是普通文件：${fileName}`);
      if (info.size > MAX_SKILL_RESOURCE_FILE_BYTES)
        throw new SkillError('skill-reference-invalid', `技能资源过大：${fileName}`);
      let raw: string;
      try {
        raw = await readFile(path, 'utf8');
      } catch {
        throw new SkillError('skill-reference-invalid', `技能资源不可读：${fileName}`);
      }
      return truncateUtf8(raw.trim(), MAX_SKILL_REFERENCE_BYTES);
    }
    const requested = directory ? `${directory}/${fileName}` : fileName;
    throw new SkillError('skill-reference-invalid', `未知技能资源：${requested}`);
  }
}

async function copySkillTree(
  source: string,
  target: string,
  budget: { bytes: number; entries: number },
): Promise<void> {
  const child = relative(source, target);
  if (child === '' || (!child.startsWith('..') && !isAbsolute(child)))
    throw new SkillError('skill-invalid', '不能把技能导入到自身的子目录');
  await mkdir(target, { recursive: false });
  const entries = await readdir(source, { withFileTypes: true });
  budget.entries += entries.length;
  if (budget.entries > MAX_SKILL_IMPORT_ENTRIES)
    throw new SkillError(
      'skill-import-too-large',
      `技能目录条目超过 ${MAX_SKILL_IMPORT_ENTRIES} 个`,
    );
  for (const entry of entries) {
    if (entry.name === '.git') continue;
    if (entry.isSymbolicLink())
      throw new SkillError('skill-symlink', `技能目录包含符号链接：${entry.name}`);
    const from = join(source, entry.name);
    const to = join(target, entry.name);
    if (entry.isDirectory()) {
      await copySkillTree(from, to, budget);
      continue;
    }
    if (!entry.isFile())
      throw new SkillError('skill-invalid', `技能目录包含不支持的文件：${entry.name}`);
    const info = await lstat(from);
    budget.bytes += info.size;
    if (budget.bytes > MAX_SKILL_IMPORT_BYTES)
      throw new SkillError('skill-import-too-large', '技能目录超过 10 MiB');
    await copyFile(from, to);
  }
}

export function fitResult(result: SkillLoadResult): SkillLoadResult {
  const fitted: SkillLoadResult = {
    ...result,
    references: [...result.references],
    scripts: [...result.scripts],
    assets: [...result.assets],
  };
  while (serializedBytes(fitted) > MAX_SKILL_RESULT_BYTES) {
    if (fitted.assets.length > 0) {
      fitted.assets.pop();
      fitted.truncated = true;
      continue;
    }
    if (fitted.scripts.length > 0) {
      fitted.scripts.pop();
      fitted.truncated = true;
      continue;
    }
    if (fitted.references.length > 0) {
      fitted.references.pop();
      fitted.truncated = true;
      continue;
    }
    const contentBytes = Buffer.byteLength(fitted.content, 'utf8');
    if (contentBytes > 0) {
      fitted.content =
        contentBytes <= 256 ? '' : truncateUtf8(fitted.content, Math.floor(contentBytes / 2)).text;
      fitted.truncated = true;
      continue;
    }
    break;
  }
  return fitted;
}

function serializedBytes(result: SkillLoadResult): number {
  return Buffer.byteLength(JSON.stringify({ type: 'skill', ...result }), 'utf8');
}

export function truncateUtf8(
  value: string,
  maxBytes: number,
): { text: string; truncated: boolean } {
  if (Buffer.byteLength(value, 'utf8') <= maxBytes) return { text: value, truncated: false };
  const bytes = Buffer.from(value, 'utf8').subarray(0, maxBytes);
  const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  return { text: `${text}\n\n[...truncated...]`, truncated: true };
}

function toView(skill: SkillEntry): SkillView {
  return {
    name: skill.name,
    ...(skill.pluginId
      ? { displayName: skill.localName, pluginId: skill.pluginId, pluginName: skill.pluginName }
      : {}),
    description: skill.description,
    ...(skill.version ? { version: skill.version } : {}),
    source: skill.source,
    enabled: skill.enabled,
    modelInvocable: skill.modelInvocable,
    referenceCount: skill.references.length,
    scriptCount: skill.scripts.length,
    assetCount: skill.assets.length,
  };
}

function toWarningView(warning: SkillScanWarning): SkillWarningView {
  return { code: warning.code, message: warning.message };
}

export async function liveResources(skill: SkillEntry): Promise<{
  references: string[];
  scripts: string[];
  assets: string[];
}> {
  const [references, scripts, assets] = await Promise.all([
    listResourceNames(join(skill.directory, 'references'), MAX_SKILL_RESULT_RESOURCES),
    listResourceNames(join(skill.directory, 'scripts'), MAX_SKILL_RESULT_RESOURCES),
    listResourceNames(join(skill.directory, 'assets'), MAX_SKILL_RESULT_RESOURCES),
  ]);
  return { references, scripts, assets };
}

async function cleanImportTemps(directory: string): Promise<void> {
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || !/^\..+\.tmp-[0-9a-f-]{36}$/.test(entry.name)) continue;
    await rm(join(directory, entry.name), { recursive: true, force: true }).catch((error) => {
      console.warn('[LimeA] 技能导入临时目录清理失败', entry.name, error);
    });
  }
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch {
    return false;
  }
}

function isAbsentPathError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error.code === 'ENOENT' || error.code === 'ENOTDIR')
  );
}
