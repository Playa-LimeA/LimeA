import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { ConnectionGrantIdentity } from '../../application/ports/plugin-store.ts';
import type {
  TeamGroupPluginGrant,
  TeamGroupPluginStore,
} from '../../application/ports/team-group-plugin-store.ts';
import { groupConnectorForTool } from '../../application/connections/providers/group-connector-tools.ts';
import { isConnectionWriteTool } from '../../application/connections/providers/connection-operations.ts';
import type { Registration } from '../../shared/contracts/connections.ts';
import { fail } from './errors.ts';

export const connectionStateTable = (registration?: Registration) =>
  registration === 'github'
    ? 'github_connection_state'
    : registration === 'google'
      ? 'google_connection_state'
      : registration === 'todoist'
        ? 'todoist_connection_state'
        : registration === 'dida365'
          ? 'dida365_connection_state'
          : registration === 'baidu-netdisk'
            ? 'baidu_netdisk_connection_state'
            : 'connection_state';

const grantFields = `g.room_id AS roomId,g.tool_name AS toolName,g.grant_id AS grantId,
  g.installation_id AS installationId,g.digest,g.connection_id AS connectionId,
  g.generation,g.grant_version AS grantVersion`;

function ordinaryGrant(db: DatabaseSync, name: string): ConnectionGrantIdentity | undefined {
  const found = groupConnectorForTool(name);
  if (!found) return undefined;
  const { spec, toolId } = found;
  return db
    .prepare(
      `SELECT p.value->>'$.installationId' AS installationId,p.value->>'$.digest' AS digest,
    v.value->>'$.connectionId' AS connectionId,v.value->>'$.generation' AS generation,
    v.value->>'$.version' AS grantVersion
    FROM ${connectionStateTable(spec.registration)} c, json_each(c.payload,'$.grants') v,
      plugin_settings s,json_each(s.payload,'$.plugins') p,json_each(p.value,'$.manifest.tools') t
    WHERE c.singleton=1 AND s.singleton=1 AND p.value->>'$.manifest.id'=? AND p.value->>'$.manifest.apiVersion'=10
      AND p.value->>'$.enabled'=1 AND coalesce(p.value->>'$.pendingUpdate',0)=0 AND t.value->>'$.id'=? AND coalesce(t.value->>'$.access','read')=?
      AND EXISTS(SELECT 1 FROM json_each(t.value,'$.modes') WHERE value='chat')
      AND EXISTS(SELECT 1 FROM json_each(p.value,'$.manifest.connections') x WHERE x.value->>'$.provider'=? AND x.value->>'$.permissionSet'=?)
      AND c.payload->>'$.current.status'='connected' AND c.payload->>'$.current.credentials' IS NOT NULL
      AND v.value->>'$.allowed'=1 AND v.value->>'$.permissionSet'=?
      AND v.value->>'$.installationId'=p.value->>'$.installationId' AND v.value->>'$.digest'=p.value->>'$.digest'
      AND v.value->>'$.connectionId'=c.payload->>'$.current.id' AND v.value->>'$.generation'=c.payload->>'$.current.generation'`,
    )
    .get(
      spec.pluginId,
      toolId,
      isConnectionWriteTool(name) ? 'write' : 'read',
      spec.registration,
      spec.permissionSet,
      spec.permissionSet,
    ) as ConnectionGrantIdentity | undefined;
}

export function matchesGroupConnection(
  left: ConnectionGrantIdentity,
  right: ConnectionGrantIdentity | undefined,
) {
  return (
    !!right &&
    left.installationId === right.installationId &&
    left.digest === right.digest &&
    left.connectionId === right.connectionId &&
    left.generation === right.generation &&
    left.grantVersion === right.grantVersion
  );
}

const roomForLiveRun = `SELECT q.room_id AS roomId FROM runs r
  JOIN team_group_attempts t ON t.run_id=r.run_id AND t.request_key=r.request_key
  JOIN team_group_replies q ON q.reply_id=t.reply_id AND q.session_id=r.session_id AND q.attempt=t.attempt
  JOIN team_group_batches b ON b.room_id=q.room_id AND b.message_id=q.message_id AND b.generation=t.generation
  JOIN team_group_members m ON m.character_id=q.character_id AND m.room_id=q.room_id
  JOIN team_company_members c ON c.character_id=m.character_id
  JOIN character_library l ON l.character_id=c.character_id
  JOIN character_revisions v ON v.character_id=l.character_id AND v.revision=l.latest_revision
  WHERE r.run_id=? AND r.status='running' AND q.state='running' AND q.revoked=0
    AND length(json_extract(v.summary,'$.name'))>0 AND b.state='running' AND b.reply_id IS NULL
    AND NOT EXISTS(SELECT 1 FROM team_group_schedule_messages s WHERE s.room_id=q.room_id AND s.message_id=q.message_id)`;

function listGrants(db: DatabaseSync, roomId: string): TeamGroupPluginGrant[] {
  const rows = db
    .prepare(
      `SELECT ${grantFields} FROM team_group_plugin_grants g WHERE g.room_id=? ORDER BY g.tool_name`,
    )
    .all(roomId);
  return rows.flatMap((row) => {
    const found = groupConnectorForTool(String(row.toolName));
    if (!found) return [];
    const grant = { ...row, pluginId: found.spec.pluginId } as unknown as TeamGroupPluginGrant;
    return matchesGroupConnection(grant, ordinaryGrant(db, grant.toolName)) ? [grant] : [];
  });
}

export function activeGroupPluginExecution(
  db: DatabaseSync,
  executionId: string,
  registration?: Registration,
) {
  const row = db
    .prepare(
      `SELECT ${grantFields},e.input_json AS inputJson,e.status AS executionStatus,
    e.run_id AS runId,r.session_id AS sessionId FROM team_group_plugin_executions x
    JOIN team_group_plugin_grants g ON g.grant_id=x.grant_id
    JOIN tool_executions e ON e.execution_id=x.execution_id AND e.name=g.tool_name
    JOIN runs r ON r.run_id=e.run_id WHERE e.execution_id=? AND e.status IN ('queued','running')`,
    )
    .get(executionId) as
    | (Omit<TeamGroupPluginGrant, 'pluginId'> & {
        inputJson: string;
        executionStatus: string;
        runId: string;
        sessionId: string;
      })
    | undefined;
  const found = row ? groupConnectorForTool(row.toolName) : undefined;
  if (
    !row ||
    !found ||
    (registration && found.spec.registration !== registration) ||
    db.prepare(roomForLiveRun).get(row.runId)?.roomId !== row.roomId ||
    !matchesGroupConnection(row, ordinaryGrant(db, row.toolName))
  )
    return null;
  return row;
}

export function isTeamGroupPluginExecutionActive(
  db: DatabaseSync,
  executionId: string,
  registration?: Registration,
): boolean {
  return !!activeGroupPluginExecution(db, executionId, registration);
}

export function createTeamGroupPluginRepositories(db: DatabaseSync): {
  [K in keyof TeamGroupPluginStore]: (
    ...args: Parameters<TeamGroupPluginStore[K]>
  ) => Awaited<ReturnType<TeamGroupPluginStore[K]>>;
} {
  return {
    listTeamGroupPluginGrants: (roomId) => listGrants(db, roomId),
    setTeamGroupPluginGrant({ roomId, toolName, grant }) {
      if (
        !db.prepare('SELECT 1 FROM team_groups WHERE room_id=?').get(roomId) ||
        !groupConnectorForTool(toolName)
      )
        fail('team-group-plugin-unavailable', '群或工具不可用');
      if (!grant) {
        db.prepare('DELETE FROM team_group_plugin_grants WHERE room_id=? AND tool_name=?').run(
          roomId,
          toolName,
        );
        return;
      }
      if (!matchesGroupConnection(grant, ordinaryGrant(db, toolName)))
        fail('team-group-plugin-unavailable', '工具或账号许可已变化');
      if (listGrants(db, roomId).some((existing) => existing.toolName === toolName)) return;
      db.prepare(
        `INSERT OR REPLACE INTO team_group_plugin_grants
        (room_id,tool_name,grant_id,installation_id,digest,connection_id,generation,grant_version)
        VALUES(?,?,?,?,?,?,?,?)`,
      ).run(
        roomId,
        toolName,
        randomUUID(),
        grant.installationId,
        grant.digest,
        grant.connectionId,
        grant.generation,
        grant.grantVersion,
      );
    },
    listTeamGroupRunPluginGrants(runId) {
      const roomId = db.prepare(roomForLiveRun).get(runId)?.roomId;
      return typeof roomId === 'string' ? listGrants(db, roomId) : [];
    },
    bindTeamGroupPluginExecution({ runId, executionId, toolName, grantId }) {
      const roomId = db.prepare(roomForLiveRun).get(runId)?.roomId;
      if (
        typeof roomId !== 'string' ||
        !listGrants(db, roomId).some((g) => g.grantId === grantId && g.toolName === toolName)
      )
        return false;
      const tool = db
        .prepare(
          "SELECT 1 FROM tool_executions WHERE execution_id=? AND run_id=? AND name=? AND status='queued'",
        )
        .get(executionId, runId, toolName);
      if (!tool) return false;
      db.prepare(
        'INSERT INTO team_group_plugin_executions(execution_id,grant_id) VALUES(?,?) ON CONFLICT(execution_id) DO NOTHING',
      ).run(executionId, grantId);
      return (
        db
          .prepare('SELECT grant_id FROM team_group_plugin_executions WHERE execution_id=?')
          .get(executionId)?.grant_id === grantId
      );
    },
    isTeamGroupPluginExecutionActive: (id, registration) =>
      isTeamGroupPluginExecutionActive(db, id, registration),
  };
}
