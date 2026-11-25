import type { ToolDefinition } from '../../harness/ports/tool.ts';
import type { ToolStore } from '../../harness/ports/tool-store.ts';
import {
  teamSkillInstallInputSchema,
  type TeamSkillInstallResult,
} from '../../shared/contracts/team-skills.ts';
import type { TeamSkillStore } from '../ports/team-skill-store.ts';
import type { SkillService } from './skill-service.ts';
import { readTeamSkillVersion } from './team-skill-version.ts';

export function createTeamSkillService(options: {
  skills: Pick<SkillService, 'teamCandidates'>;
  store: TeamSkillStore & Pick<ToolStore, 'getToolExecution'>;
}) {
  const { skills, store } = options;

  const installTool: ToolDefinition = {
    name: 'InstallSkill',
    inputSchema: teamSkillInstallInputSchema,
    description:
      'Install a named, enabled local skill for this role only. Requires an explicit command from the current user, for example “Install skill exact-skill-name”. Ask for the exact name or command when unclear. Report the result.',
    descriptionByLanguage: {
      'zh-CN':
        '为当前角色安装一个已启用的本地技能。仅在用户本轮明确发送安装指令时调用，例如「安装技能 exact-skill-name」。名称或指令不清楚时请用户确认。根据工具结果反馈。',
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

  return { installTool };
}
