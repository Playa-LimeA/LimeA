import type { DatabaseSync } from 'node:sqlite';
import { teamDirectSessionId } from '../../application/conversations/team-direct-session.ts';
import type { SyncTeamSkillStore } from '../../application/ports/team-skill-store.ts';
import { isTeamDirectSession } from '../../shared/contracts/team-direct.ts';
import {
  teamSkillInstallInputSchema,
  teamSkillNameSchema,
  type TeamSkillBinding,
  type TeamSkillInstallResult,
} from '../../shared/contracts/team-skills.ts';
import { directUserInput, hasRunSteering } from './direct-user-input.ts';
import { fail } from './errors.ts';
import { teamDirectory } from './team-notices.ts';
import { createToolRepositories } from './tool-executions.ts';

function requestedSkill(message: string) {
  const line = message.trim();
  if (/[\r\n]/u.test(line)) return null;
  const match =
    /^(?:(?:请|麻烦|帮我|给你)\s*){0,2}(?:安装|装上|装)(?:一下)?(?:技能)?\s*[:：]?\s*([a-z0-9-]+|`[a-z0-9-]+`)(?:\s*技能)?\s*[。！.!]?$/u.exec(
      line,
    ) ??
    /^(?:please\s+)?install\s+(?:(?:the\s+)?skill\s+)?([a-z0-9-]+|`[a-z0-9-]+`)(?:\s+skill)?\s*[.!]?$/iu.exec(
      line,
    );
  const parsed = teamSkillNameSchema.safeParse(match?.[1]?.replace(/^`|`$/g, ''));
  return parsed.success ? parsed.data : null;
}

export function createTeamSkillRepositories(
  db: DatabaseSync,
  transact: <T>(action: () => T) => T,
): SyncTeamSkillStore {
  const tools = createToolRepositories(db, (action) => action());
  const isCurrentMember = (id: string) => teamDirectory(db).some((member) => member.id === id);
  function getTeamSkillRun(runId: string) {
    const input = directUserInput(db, runId);
    if (!input || !isTeamDirectSession(input.sessionId)) return null;
    const row = db
      .prepare(
        `SELECT c.character_id
          FROM runs r JOIN conversation_characters c USING(session_id)
          JOIN run_characters rc USING(run_id)
          WHERE r.run_id=? AND r.conversation_mode='chat'
          AND json_extract(rc.snapshot,'$.characterId')=c.character_id`,
      )
      .get(runId);
    const characterId = row?.character_id;
    if (
      typeof characterId !== 'string' ||
      input.sessionId !== teamDirectSessionId(characterId) ||
      !isCurrentMember(characterId)
    )
      return null;
    const requested = hasRunSteering(db, runId) ? null : requestedSkill(input.content);
    const consumed =
      requested &&
      db
        .prepare(
          `SELECT 1 FROM tool_executions WHERE run_id=? AND name='InstallSkill' AND status='succeeded'
            AND json_extract(result_json,'$.name')=?
            AND json_extract(result_json,'$.status') IN ('installed','already-installed') LIMIT 1`,
        )
        .get(runId, requested);
    return { characterId, installRequest: consumed ? null : requested };
  }

  function bind(
    characterId: string,
    candidate: TeamSkillBinding,
  ): TeamSkillInstallResult['status'] {
    if (!isCurrentMember(characterId)) return 'not-authorized';
    const name = teamSkillNameSchema.parse(candidate.name);
    if (
      (candidate.source !== 'official' && candidate.source !== 'user') ||
      !/^[0-9a-f]{64}$/.test(candidate.digest) ||
      db.prepare('SELECT 1 FROM skills WHERE skill_id=? AND enabled=0').get(name)
    )
      return 'unavailable';
    const current = db
      .prepare('SELECT source,digest FROM team_character_skills WHERE character_id=? AND name=?')
      .get(characterId, name);
    if (current?.source === candidate.source && current.digest === candidate.digest)
      return 'already-installed';

    db.prepare(
      `INSERT INTO team_character_skills(character_id,name,source,digest) VALUES(?,?,?,?)
        ON CONFLICT(character_id,name) DO UPDATE SET source=excluded.source,digest=excluded.digest`,
    ).run(characterId, name, candidate.source, candidate.digest);
    return 'installed';
  }

  return {
    isTeamSkillMember: isCurrentMember,
    getTeamSkillRun,
    listTeamSkillBindings(characterId) {
      if (!isCurrentMember(characterId)) return [];
      const rows = db
        .prepare(
          `SELECT name,source,digest FROM team_character_skills s WHERE character_id=?
            AND NOT EXISTS (SELECT 1 FROM skills WHERE skill_id=s.name AND enabled=0)
            ORDER BY name`,
        )
        .all(characterId) as unknown as TeamSkillBinding[];
      return rows.map((row) => ({ ...row }));
    },
    executeTeamSkillInstall(input) {
      return transact(() => {
        const tool = tools.getToolExecution(input.executionId);
        if (!tool || tool.name !== 'InstallSkill') fail('tool-missing', '缺少技能安装执行记录');
        if (tool.result?.type === 'team-skill-install') return tool.result;
        if (tool.status !== 'running') fail('tool-finished', '技能安装工具尚未领取或已结束');
        const { name } = teamSkillInstallInputSchema.parse(tool.input);
        const run = getTeamSkillRun(tool.runId);
        const result: TeamSkillInstallResult = {
          type: 'team-skill-install',
          name,
          status:
            run?.installRequest === name && input.name === name
              ? bind(run.characterId, input)
              : 'not-authorized',
        };
        tools.finishTool({ executionId: input.executionId, status: 'succeeded', result });
        return result;
      });
    },
    bindConfirmedTeamSkill(input) {
      return transact(() =>
        input.source === 'user' ? bind(input.characterId, input) : 'unavailable',
      );
    },
    removeTeamSkillBinding({ characterId, name }) {
      const skill = teamSkillNameSchema.parse(name);
      transact(() => {
        if (!isCurrentMember(characterId)) fail('team-member-unavailable', '公司成员不可用');
        db.prepare('DELETE FROM team_character_skills WHERE character_id=? AND name=?').run(
          characterId,
          skill,
        );
      });
    },
  };
}
