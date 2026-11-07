import { createHash } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, relative, resolve } from 'node:path';
import type { PluginRecord } from '../../shared/contracts/plugin-management.ts';
import { inspectSkillDirectory } from './skill-scanner.ts';
import type { SkillRecord, SkillScanWarning } from './types.ts';

export function skillPreferenceId(skill: Pick<SkillRecord, 'name' | 'pluginId'>): string {
  return skill.pluginId
    ? `plugin:${createHash('sha256').update(skill.name).digest('hex').slice(0, 48)}`
    : skill.name;
}

/** Only installed, active, content-addressed plugin packages contribute skills. */
export async function scanPluginSkills(records: readonly PluginRecord[]) {
  const skills: SkillRecord[] = [];
  const warnings: SkillScanWarning[] = [];
  for (const plugin of records) {
    if (!plugin.enabled || plugin.pendingUpdate || !('skills' in plugin.manifest)) continue;
    for (const entry of plugin.manifest.skills) {
      try {
        const root = await realpath(plugin.directory);
        const directory = await realpath(dirname(resolve(root, entry)));
        const child = relative(root, directory);
        if (!child || child.startsWith('..') || isAbsolute(child))
          throw new Error('outside-package');
        const result = await inspectSkillDirectory(directory, 'plugin');
        if ('warning' in result) {
          warnings.push(result.warning);
          continue;
        }
        if (basename(directory) !== result.skill.name) throw new Error('directory-name-mismatch');
        const name = `${plugin.manifest.id}:${result.skill.name}`;
        if (skills.some((skill) => skill.name === name)) throw new Error('duplicate');
        skills.push({
          ...result.skill,
          name,
          localName: result.skill.name,
          pluginId: plugin.manifest.id,
          pluginName: plugin.manifest.name,
          pluginDigest: plugin.digest,
          ...(plugin.installationId ? { pluginInstallationId: plugin.installationId } : {}),
          version: plugin.manifest.version,
        });
      } catch {
        warnings.push({
          path: entry,
          code: 'skill-scan-incomplete',
          message: `插件技能不可用：${plugin.manifest.id}/${entry}`,
        });
      }
    }
  }
  return { skills, warnings };
}
