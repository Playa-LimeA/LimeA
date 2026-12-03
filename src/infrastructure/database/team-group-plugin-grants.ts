import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { ConnectionGrantIdentity } from '../../application/ports/plugin-store.ts';
import type {
  TeamGroupPluginGrant,
  TeamGroupPluginStore,
} from '../../application/ports/team-group-plugin-store.ts';
import { teamGroupGmailToolId } from '../../application/connections/providers/group-gmail-tools.ts';
import { isGmailWriteTool } from '../../application/connections/providers/gmail-operations.ts';
import { GMAIL_PLUGIN_ID } from '../../shared/contracts/connections.ts';
import { fail } from './errors.ts';

const grantFields = `g.room_id AS roomId,g.tool_name AS toolName,g.grant_id AS grantId,
  g.installation_id AS installationId,g.digest,g.connection_id AS connectionId,
  g.generation,g.grant_version AS grantVersion`;

function ordinaryGrant(db: DatabaseSync, name: string): ConnectionGrantIdentity | undefined {
  const id = teamGroupGmailToolId(name);
  if (!id) return undefined;
  return db
    .prepare(
      `SELECT p.value->>'$.installationId' AS installationId,p.value->>'$.digest' AS digest,
    v.value->>'$.connectionId' AS connectionId,v.value->>'$.generation' AS generation,
    v.value->>'$.version' AS grantVersion
    FROM google_connection_state c, json_each(c.payload,'$.grants') v,
      plugin_settings s,json_each(s.payload,'$.plugins') p,json_each(p.value,'$.manifest.tools') t
    WHERE c.singleton=1 AND s.singleton=1 AND p.value->>'$.manifest.id'=? AND p.value->>'$.manifest.apiVersion'=10
      AND p.value->>'$.enabled'=1 AND coalesce(p.value->>'$.pendingUpdate',0)=0 AND t.value->>'$.id'=? AND coalesce(t.value->>'$.access','read')=?
      AND EXISTS(SELECT 1 FROM json_each(t.value,'$.modes') WHERE value='chat')
      AND EXISTS(SELECT 1 FROM json_each(p.value,'$.manifest.connections') x WHERE x.value->>'$.provider'='google' AND x.value->>'$.permissionSet'='gmail-modify')
      AND c.payload->>'$.current.status'='connected' AND c.payload->>'$.current.credentials' IS NOT NULL
      AND v.value->>'$.allowed'=1 AND v.value->>'$.permissionSet'='gmail-modify'
      AND v.value->>'$.installationId'=p.value->>'$.installationId' AND v.value->>'$.digest'=p.value->>'$.digest'
      AND v.value->>'$.connectionId'=c.payload->>'$.current.id' AND v.value->>'$.generation'=c.payload->>'$.current.generation'`,
    )
    .get(GMAIL_PLUGIN_ID, id, isGmailWriteTool(name) ? 'write' : 'read') as
    ConnectionGrantIdentity | undefined;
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
    const grant = { ...row, pluginId: GMAIL_PLUGIN_ID } as unknown as TeamGroupPluginGrant;
    return matchesGroupConnection(grant, ordinaryGrant(db, grant.toolName)) ? [grant] : [];
  });
}

export function activeGroupPluginExecution(db: DatabaseSync, executionId: string) {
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
  if (
    !row ||
    db.prepare(roomForLiveRun).get(row.runId)?.roomId !== row.roomId ||
    !matchesGroupConnection(row, ordinaryGrant(db, row.toolName))
  )
    return null;
  return row;
}

export function isTeamGroupPluginExecutionActive(db: DatabaseSync, executionId: string): boolean {
  return !!activeGroupPluginExecution(db, executionId);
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
        !teamGroupGmailToolId(toolName)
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
    isTeamGroupPluginExecutionActive: (id) => isTeamGroupPluginExecutionActive(db, id),
  };
}
