import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type {
  TeamGroupPluginGrant,
  TeamGroupPluginGrantIdentity,
  TeamGroupPluginStore,
} from '../../application/ports/team-group-plugin-store.ts';
import { pluginToolName } from '../../harness/ports/plugin-tool-name.ts';
import type { Registration } from '../../shared/contracts/connections.ts';
import { pluginRecordSchema, type PluginRecord } from '../../shared/contracts/plugin-management.ts';
import { isConnectorPluginManifest } from '../../shared/contracts/plugin-manifest.ts';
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

interface ResolvedGroupTool {
  pluginId: string;
  registration?: Registration;
  identity?: TeamGroupPluginGrantIdentity;
}

function listStoredPlugins(db: DatabaseSync): PluginRecord[] {
  const row = db.prepare('SELECT payload FROM plugin_settings WHERE singleton=1').get() as
    { payload?: string } | undefined;
  if (!row?.payload) return [];
  try {
    const parsed = JSON.parse(row.payload) as { plugins?: unknown };
    if (!Array.isArray(parsed.plugins)) return [];
    const records: PluginRecord[] = [];
    for (const item of parsed.plugins) {
      const checked = pluginRecordSchema.safeParse(item);
      if (checked.success) records.push(checked.data);
    }
    return records;
  } catch {
    return [];
  }
}

function readConnectionGrant(
  db: DatabaseSync,
  registration: Registration,
  permissionSet: string,
  installationId: string,
  digest: string,
): TeamGroupPluginGrantIdentity | undefined {
  const row = db
    .prepare(
      `SELECT v.value->>'$.connectionId' AS connectionId,
        CAST(v.value->>'$.generation' AS INTEGER) AS generation,
        CAST(v.value->>'$.version' AS INTEGER) AS grantVersion
      FROM ${connectionStateTable(registration)} c, json_each(c.payload,'$.grants') v
      WHERE c.singleton=1
        AND c.payload->>'$.current.status'='connected'
        AND c.payload->>'$.current.credentials' IS NOT NULL
        AND v.value->>'$.allowed'=1
        AND COALESCE(v.value->>'$.permissionSet', CASE WHEN ?='notion' THEN 'notion-read' END)=?
        AND v.value->>'$.installationId'=?
        AND v.value->>'$.digest'=?
        AND v.value->>'$.connectionId'=c.payload->>'$.current.id'
        AND v.value->>'$.generation'=c.payload->>'$.current.generation'`,
    )
    .get(registration, permissionSet, installationId, digest) as
    { connectionId?: string; generation?: number; grantVersion?: number } | undefined;
  if (
    !row?.connectionId ||
    typeof row.generation !== 'number' ||
    typeof row.grantVersion !== 'number'
  )
    return undefined;
  return {
    installationId,
    digest,
    connectionId: row.connectionId,
    generation: row.generation,
    grantVersion: row.grantVersion,
  };
}

/** 按已安装且启用的版本 19+ 插件清单解析声明支持群聊（modes 含 'group'）的工具及其当前授权身份。 */
function resolveDeclaredGroupTool(
  db: DatabaseSync,
  toolName: string,
): ResolvedGroupTool | undefined {
  for (const plugin of listStoredPlugins(db)) {
    const manifest = plugin.manifest;
    if (
      !plugin.enabled ||
      plugin.pendingUpdate ||
      !plugin.installationId ||
      manifest.apiVersion < 19 ||
      !('tools' in manifest)
    )
      continue;
    const matched = manifest.tools.find(
      (tool) =>
        !tool.panelId &&
        tool.modes.includes('group') &&
        pluginToolName(manifest.id, tool.id) === toolName,
    );
    if (!matched) continue;
    if (isConnectorPluginManifest(manifest)) {
      const connection = manifest.connections[0]!;
      const identity = readConnectionGrant(
        db,
        connection.provider,
        connection.permissionSet,
        plugin.installationId,
        plugin.digest,
      );
      return {
        pluginId: manifest.id,
        registration: connection.provider,
        ...(identity ? { identity } : {}),
      };
    }
    return {
      pluginId: manifest.id,
      identity: {
        installationId: plugin.installationId,
        digest: plugin.digest,
        connectionId: null,
        generation: null,
        grantVersion: null,
      },
    };
  }
  return undefined;
}

export function matchesGroupConnection(
  left: TeamGroupPluginGrantIdentity,
  right: TeamGroupPluginGrantIdentity | undefined,
) {
  return (
    !!right &&
    left.installationId === right.installationId &&
    left.digest === right.digest &&
    (left.connectionId ?? null) === (right.connectionId ?? null) &&
    (left.generation ?? null) === (right.generation ?? null) &&
    (left.grantVersion ?? null) === (right.grantVersion ?? null)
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
    const toolName = String(row.toolName);
    const resolved = resolveDeclaredGroupTool(db, toolName);
    if (!resolved) return [];
    const grant: TeamGroupPluginGrant = {
      roomId: String(row.roomId),
      pluginId: resolved.pluginId,
      toolName,
      grantId: String(row.grantId),
      installationId: String(row.installationId),
      digest: String(row.digest),
      connectionId: row.connectionId == null ? null : String(row.connectionId),
      generation: row.generation == null ? null : Number(row.generation),
      grantVersion: row.grantVersion == null ? null : Number(row.grantVersion),
    };
    return matchesGroupConnection(grant, resolved.identity) ? [grant] : [];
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
  const resolved = row ? resolveDeclaredGroupTool(db, row.toolName) : undefined;
  if (
    !row ||
    !resolved ||
    (registration && resolved.registration !== registration) ||
    db.prepare(roomForLiveRun).get(row.runId)?.roomId !== row.roomId ||
    !matchesGroupConnection(row, resolved.identity)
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
      if (!db.prepare('SELECT 1 FROM team_groups WHERE room_id=?').get(roomId))
        fail('team-group-plugin-unavailable', '群或工具不可用');
      if (!grant) {
        db.prepare('DELETE FROM team_group_plugin_grants WHERE room_id=? AND tool_name=?').run(
          roomId,
          toolName,
        );
        return;
      }
      const resolved = resolveDeclaredGroupTool(db, toolName);
      if (!resolved) fail('team-group-plugin-unavailable', '群或工具不可用');
      if (!resolved.identity || !matchesGroupConnection(grant, resolved.identity))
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
        grant.connectionId ?? null,
        grant.generation ?? null,
        grant.grantVersion ?? null,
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
