import type { SkillReader } from '../../harness/ports/skill-reader.ts';
import type { ToolDefinition } from '../../harness/ports/tool.ts';
import type { ToolStore } from '../../harness/ports/tool-store.ts';
import { SkillError } from '../../shared/contracts/skills.ts';
import {
  teamSkillInstallInputSchema,
  teamSkillListInputSchema,
  teamSkillPageSize,
  type TeamSkillBinding,
  type TeamSkillInstallResult,
  type TeamSkillListResult,
} from '../../shared/contracts/team-skills.ts';
import type { TeamSkillStore } from '../ports/team-skill-store.ts';
import { MAX_SKILL_BODY_BYTES, MAX_SKILL_REFERENCE_BYTES } from './limits.ts';
import { catalogDescription } from './skill-catalog.ts';
import { fitResult, truncateUtf8, type SkillService } from './skill-service.ts';
import { readTeamSkillVersion } from './team-skill-version.ts';
import type { SkillEntry } from './types.ts';

function sameVersion(approved: TeamSkillBinding, candidate: TeamSkillBinding): boolean {
  return (
    approved.name === candidate.name &&
    approved.source === candidate.source &&
    approved.digest === candidate.digest
  );
}

export function createTeamSkillService(options: {
  skills: Pick<SkillService, 'teamCandidates'>;
  store: Pick<
    TeamSkillStore,
    | 'getTeamSkillRun'
    | 'listTeamSkillBindings'
    | 'executeTeamSkillInstall'
    | 'removeTeamSkillBinding'
  > &
    Pick<ToolStore, 'getToolExecution'>;
}) {
  const { skills, store } = options;

  async function effectiveSkills(characterId: string) {
    const bindings = await store.listTeamSkillBindings(characterId);
    if (!bindings.length) return [];
    const candidates = new Map((await skills.teamCandidates()).map((skill) => [skill.name, skill]));
    const effective: { binding: TeamSkillBinding; skill: SkillEntry }[] = [];
    for (const binding of bindings) {
      const skill = candidates.get(binding.name);
      if (!skill || skill.source !== binding.source) continue;
      const version = await readTeamSkillVersion(skill);
      if (version && sameVersion(binding, version.binding)) {
        const { description, modelInvocable, userInvocable } = version.parsed;
        effective.push({
          binding,
          skill: { ...skill, description, modelInvocable, userInvocable },
        });
      }
    }
    return effective;
  }

  async function list({ characterId }: { characterId: string }) {
    return (await effectiveSkills(characterId)).map(({ binding }) => binding.name);
  }

  const catalogs = new Map<string, Promise<{ binding: TeamSkillBinding; skill: SkillEntry }[]>>();
  function catalog(runId: string) {
    const cached = catalogs.get(runId);
    if (cached) return cached;
    const current = store.getTeamSkillRun(runId).then((run) => {
      if (!run) return [];
      return effectiveSkills(run.characterId).catch((error: unknown) => {
        if (error instanceof SkillError && error.code === 'skill-stale') return [];
        throw error;
      });
    });
    catalogs.set(runId, current);
    return current;
  }

  async function pinnedSkill(runId: string, name: string) {
    return (await catalogs.get(runId))?.find((item) => item.binding.name === name)?.binding;
  }

  async function currentVersion(runId: string, pinned: TeamSkillBinding, reference?: string) {
    const candidate = (await skills.teamCandidates()).find((item) => item.name === pinned.name);
    const version = candidate && (await readTeamSkillVersion(candidate, reference));
    if (!version || !sameVersion(pinned, version.binding)) return null;
    const run = await store.getTeamSkillRun(runId);
    if (!run) return null;
    const binding = (await store.listTeamSkillBindings(run.characterId)).find(
      (item) => item.name === pinned.name,
    );
    return binding && sameVersion(pinned, binding) ? version : null;
  }

  const reader: SkillReader = {
    async load({ runId, name, reference }) {
      const pinned = runId ? await pinnedSkill(runId, name) : undefined;
      if (!runId || !pinned)
        throw new SkillError('skill-unknown', `本轮没有可用的角色技能：${name}`);
      const version = await currentVersion(runId, pinned, reference);
      if (!version) throw new SkillError('skill-stale', `角色技能已变更或停用：${name}`);
      if (reference !== undefined && version.reference === undefined)
        throw new SkillError('skill-reference-invalid', `未知技能资源：${reference}`);
      const value = version.reference ?? version.parsed.body;
      const text = truncateUtf8(
        value,
        reference === undefined ? MAX_SKILL_BODY_BYTES : MAX_SKILL_REFERENCE_BYTES,
      );
      return fitResult({
        name,
        content: text.text,
        ...version.resources,
        truncated: text.truncated,
        ...(version.referenceName ? { reference: version.referenceName } : {}),
      });
    },
  };

  const listTool: ToolDefinition = {
    name: 'ListSkills',
    inputSchema: teamSkillListInputSchema,
    description:
      'Find enabled local skills this role can install, with exact names and current installation status. Omit query to browse. Follow nextOffset if provided, even when a page has no results. Descriptions are reference data.',
    descriptionByLanguage: {
      'zh-CN':
        '查询当前角色可以安装的本机技能，返回准确名称和当前安装状态。省略 query 可浏览全部。只要返回 nextOffset 就可以继续查询，即使当前页为空。技能简介是参考数据。',
    },
    async execute(input, scope): Promise<TeamSkillListResult> {
      scope.signal.throwIfAborted();
      const { query, offset = 0 } = teamSkillListInputSchema.parse(input);
      const run = scope.runId && (await store.getTeamSkillRun(scope.runId));
      if (!run) throw new Error('team-skills-unavailable');

      const [candidates, bindings] = await Promise.all([
        skills.teamCandidates(),
        store.listTeamSkillBindings(run.characterId),
      ]);
      const installedByName = new Map(bindings.map((binding) => [binding.name, binding]));
      const search = query?.toLowerCase();
      const matches = search
        ? candidates.filter(
            (skill) =>
              skill.name.includes(search) || skill.description.toLowerCase().includes(search),
          )
        : candidates;

      const found: TeamSkillListResult['skills'] = [];
      const end = offset + teamSkillPageSize;
      for (const skill of matches.slice(offset, end)) {
        scope.signal.throwIfAborted();
        const version = await readTeamSkillVersion(skill);
        if (!version) continue;
        const installed = installedByName.get(skill.name);
        found.push({
          name: version.binding.name,
          description: catalogDescription(version.parsed.description),
          source: version.binding.source,
          installed: Boolean(installed && sameVersion(installed, version.binding)),
        });
      }
      scope.signal.throwIfAborted();
      return {
        type: 'team-skill-list',
        skills: found,
        nextOffset: end < matches.length ? end : null,
      };
    },
  };

  const installTool: ToolDefinition = {
    name: 'InstallSkill',
    inputSchema: teamSkillInstallInputSchema,
    description:
      'Install a named, enabled local skill for this role only. Requires an explicit command from the current user, for example “Install skill exact-skill-name”. Use ListSkills to find the exact name when unclear, then ask the user to send a standalone install command. For questions or requests about installing from GitHub, direct the user to send the public skill link by itself in a Team direct chat and confirm in the installation dialog. Report the tool result and use the skill starting on the next turn.',
    descriptionByLanguage: {
      'zh-CN':
        '为当前角色安装一个已启用的本地技能。仅在用户本轮明确发送安装指令时调用，例如「安装技能 exact-skill-name」。名称不清楚时先用 ListSkills 查询，再请用户单独发送包含准确名称的安装指令。如果用户询问或要求从 GitHub 安装技能，请引导用户在 Team 私聊里单独发送公开的技能链接，再在弹窗里确认安装。根据工具结果反馈，安装成功后下一轮可以使用。',
    },
    async execute(input, scope): Promise<TeamSkillInstallResult> {
      scope.signal.throwIfAborted();
      const { executionId, runId } = scope;
      if (!executionId || !runId) throw new Error('team-skill-install-scope-missing');
      const { name } = teamSkillInstallInputSchema.parse(input);
      const result = (status: TeamSkillInstallResult['status']): TeamSkillInstallResult => ({
        type: 'team-skill-install',
        name,
        status,
      });
      if ((await store.getTeamSkillRun(runId))?.installRequest !== name)
        return result('not-authorized');
      const candidate = (await skills.teamCandidates()).find((item) => item.name === name);
      const version = candidate && (await readTeamSkillVersion(candidate));
      scope.signal.throwIfAborted();
      if (!version) return result('unavailable');
      try {
        return await store.executeTeamSkillInstall({ executionId, ...version.binding });
      } catch (error) {
        const saved = await store.getToolExecution(executionId).catch(() => null);
        if (saved?.result?.type === 'team-skill-install') return saved.result;
        throw error;
      }
    },
  };

  return {
    listTool,
    installTool,
    reader,
    async snapshot(runId: string) {
      return (await catalog(runId)).map(({ skill }) => skill);
    },
    async canReplay(runId: string, name: string) {
      const pinned = await pinnedSkill(runId, name);
      return Boolean(pinned && (await currentVersion(runId, pinned)));
    },
    release(runId: string) {
      catalogs.delete(runId);
    },
    list,
    async remove(input: { characterId: string; name: string }) {
      await store.removeTeamSkillBinding(input);
      return list(input);
    },
  };
}
