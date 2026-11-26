import type { DatabaseSync } from 'node:sqlite';
import { teamDirectSessionId } from '../../application/conversations/team-direct-session.ts';
import type { TeamReadAccess, TeamReadStore } from '../../application/ports/team-read-store.ts';
import { isTeamDirectSession } from '../../shared/contracts/team-direct.ts';
import { teamMemberId } from '../../shared/contracts/team-messaging.ts';
import { teamLocalReadTools } from '../../shared/contracts/team-notice.ts';
import { permissionModeSchema, type PermissionMode } from '../../shared/contracts/workspaces.ts';
import { directUserInput } from './direct-user-input.ts';
import { fail } from './errors.ts';
import { availableScheduleOwner } from './team-automations.ts';

type SyncTeamReadStore = {
  [K in keyof TeamReadStore]: (
    ...args: Parameters<TeamReadStore[K]>
  ) => Awaited<ReturnType<TeamReadStore[K]>>;
};

export function createTeamReadRepositories(
  db: DatabaseSync,
  transact: <T>(action: () => T) => T,
  defaultPermission: () => PermissionMode,
): SyncTeamReadStore {
  function getTeamReadAccess(raw: string): TeamReadAccess | null {
    const characterId = teamMemberId.parse(raw);
    if (!availableScheduleOwner(db, characterId)) return null;
    const row = db
      .prepare(
        `SELECT a.directory, a.directory_identity, a.permission_mode, a.revision,
           CASE WHEN m.workspace_id IS NOT NULL THEN w.root END AS root
         FROM team_read_access a LEFT JOIN team_work_projects p USING(character_id)
         LEFT JOIN workspaces w ON w.workspace_id=p.workspace_id AND w.kind='project' AND w.visible=1
         LEFT JOIN workspace_modes m ON m.workspace_id=w.workspace_id AND m.conversation_mode='work'
           AND m.archived_at IS NULL
         WHERE a.character_id=?`,
      )
      .get(characterId);
    const mode = permissionModeSchema.nullable().parse(row?.permission_mode ?? null);
    const inherited = defaultPermission();
    return {
      directory:
        row?.directory == null || row.directory !== row.root
          ? null
          : { path: String(row.directory), identity: String(row.directory_identity) },
      mode,
      effectiveMode: mode ?? (inherited === 'full' ? 'request' : inherited),
      revision: Number(row?.revision ?? 0),
    };
  }

  return {
    getTeamReadAccess,
    setTeamReadAccess(input) {
      return transact(() => {
        const current = getTeamReadAccess(input.characterId);
        if (!current) return fail('team-read-member-unavailable', '角色已不在公司名册中');
        if (current.revision !== input.revision)
          return fail('team-read-settings-changed', '角色文件权限已变化，请刷新后重试');
        const mode = permissionModeSchema.nullable().parse(input.mode);
        db.prepare(
          `INSERT INTO team_read_access(character_id,permission_mode,revision)
           VALUES(?,?,?)
           ON CONFLICT(character_id) DO UPDATE SET permission_mode=excluded.permission_mode,
             revision=excluded.revision`,
        ).run(input.characterId, mode, current.revision + 1);
        return getTeamReadAccess(input.characterId)!;
      });
    },
    getTeamReadRunAccess(runId) {
      const input = directUserInput(db, runId);
      if (!input || !isTeamDirectSession(input.sessionId)) return null;
      const row = db
        .prepare(
          `SELECT c.character_id FROM runs r JOIN conversation_characters c USING(session_id)
          JOIN run_characters rc USING(run_id)
          WHERE r.run_id=? AND r.conversation_mode='chat'
            AND json_extract(rc.snapshot,'$.characterId')=c.character_id`,
        )
        .get(runId);
      const characterId = row?.character_id;
      return typeof characterId === 'string' && input.sessionId === teamDirectSessionId(characterId)
        ? getTeamReadAccess(characterId)
        : null;
    },
    hasTeamReadResult(runId) {
      return Boolean(
        db
          .prepare(
            `SELECT 1 FROM tool_executions WHERE run_id=? AND name IN (${teamLocalReadTools.map(() => '?').join(', ')}) AND status='succeeded' LIMIT 1`,
          )
          .get(runId, ...teamLocalReadTools),
      );
    },
  };
}
