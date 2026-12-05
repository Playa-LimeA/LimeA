import type { DatabaseSync } from 'node:sqlite';
import {
  connectionStateSchema,
  connectionRunBindingSchema,
  DEFAULT_CONNECTION_STATE,
  type ConnectionStore,
} from '../../application/ports/connection-store.ts';
import { fail } from './errors.ts';
import {
  isConnectionWriteTool,
  connectionWriteRegistration,
  resolveConnectionToolWrite,
} from '../../application/connections/providers/connection-operations.ts';

import { isTeamGroupSessionId } from '../../shared/contracts/team-group-session.ts';
import {
  activeGroupPluginExecution,
  connectionStateTable,
  matchesGroupConnection,
} from './team-group-plugin-grants.ts';
import {
  groupConnectorByRegistration,
  groupConnectorForTool,
} from '../../application/connections/providers/group-connector-tools.ts';
import type { ConnectionRunBinding } from '../../application/ports/connection-store.ts';
import type { Registration } from '../../shared/contracts/connections.ts';
const bindingTable = (registration?: Registration) =>
  registration === 'github'
    ? 'github_connection_run_bindings'
    : registration === 'google'
      ? 'google_connection_run_bindings'
      : registration === 'todoist'
        ? 'todoist_connection_run_bindings'
        : registration === 'dida365'
          ? 'dida365_connection_run_bindings'
          : registration === 'baidu-netdisk'
            ? 'baidu_netdisk_connection_run_bindings'
            : 'connection_run_bindings';
export function createConnectionRepositories(db: DatabaseSync): {
  [K in keyof ConnectionStore]: (
    ...args: Parameters<ConnectionStore[K]>
  ) => Awaited<ReturnType<ConnectionStore[K]>>;
} {
  // Matched IDs authorize only follow-up reads in the same live execution (e.g. Gmail search hits, GitHub installations).
  // Keep them off disk; a process restart or a new first-step request must acquire its own results.
  const groupHits = new Map<
    string,
    { runId: string; registration: Registration; readId: string; ids: Set<string> }
  >();
  const getConnectionState = (registration?: Registration) => {
    const row = db
      .prepare(`SELECT payload FROM ${connectionStateTable(registration)} WHERE singleton=1`)
      .get();
    return row
      ? connectionStateSchema.parse(JSON.parse(String(row['payload'])))
      : structuredClone(DEFAULT_CONNECTION_STATE);
  };
  function groupExecution(
    binding: ConnectionRunBinding,
    registration: Registration | undefined,
    executionId: string,
  ) {
    if (!isTeamGroupSessionId(binding.sessionId)) return null;
    const spec = registration ? groupConnectorByRegistration(registration) : undefined;
    const execution = activeGroupPluginExecution(db, executionId, registration);
    if (
      !spec ||
      binding.permissionSet !== spec.permissionSet ||
      !execution ||
      groupConnectorForTool(execution.toolName)?.spec.pluginId !== spec.pluginId ||
      execution.executionStatus !== 'running' ||
      execution.runId !== binding.runId ||
      execution.sessionId !== binding.sessionId ||
      !matchesGroupConnection(binding, execution)
    )
      fail('connection-access-denied', '当前群发言或插件授权已失效');
    return execution;
  }
  const reconcileFinishedWrites = () => {
    db.prepare(
      "UPDATE connection_writes SET status='unknown',error_code='connection-write-unknown' WHERE status='completed' AND EXISTS (SELECT 1 FROM tool_executions t WHERE t.execution_id=connection_writes.execution_id AND t.status IN ('failed','cancelled','unknown'))",
    ).run();
  };
  return {
    beginConnectionWrite(input) {
      const binding = connectionRunBindingSchema.parse(
        JSON.parse(
          String(
            db
              .prepare(`SELECT payload FROM ${bindingTable(input.registration)} WHERE run_id=?`)
              .get(input.runId)?.['payload'] ?? 'null',
          ),
        ),
      );
      if (
        binding.sessionId !== input.sessionId ||
        binding.connectionId !== input.connectionId ||
        binding.generation !== input.generation
      )
        fail('connection-write-invalid', '连接写入无效');
      const row = db
        .prepare(
          `SELECT t.input_json AS inputJson, t.name AS toolName, r.status AS runStatus, a.status AS approvalStatus, a.automatic AS automatic FROM tool_executions t JOIN runs r ON r.run_id=t.run_id JOIN tool_approvals a ON a.execution_id=t.execution_id AND a.kind='connection-write' AND a.path=? AND a.access_mode='write' AND a.input_json=t.input_json WHERE t.execution_id=? AND t.run_id=? AND r.session_id=?`,
        )
        .get(`${input.method} ${input.path}`, input.executionId, input.runId, input.sessionId);
      if (
        !row ||
        !isConnectionWriteTool(String(row['toolName'])) ||
        connectionWriteRegistration(String(row['toolName'])) !== (input.registration ?? 'notion') ||
        row['runStatus'] !== 'running' ||
        row['approvalStatus'] !== 'approved'
      )
        fail('connection-write-denied', '连接写入未获批准');
      const group = groupExecution(binding, input.registration, input.executionId);
      if (group && row['automatic']) fail('connection-write-denied', '群聊写操作需要逐次人工确认');
      if (row['automatic']) {
        const policy = db
          .prepare('SELECT permission_mode FROM tool_execution_policies WHERE execution_id=?')
          .get(input.executionId);
        if (!policy || !['auto', 'full'].includes(String(policy['permission_mode'])))
          fail('connection-write-denied', '自动批准缺少有效的宿主执行策略');
      }
      const approved = resolveConnectionToolWrite(
        String(row['toolName']),
        JSON.parse(String(row['inputJson'])),
      );
      if (
        approved.hash !== input.hash ||
        approved.method !== input.method ||
        approved.path !== input.path
      )
        fail('connection-write-denied', '连接写入与批准内容不一致');
      if (db.prepare('SELECT 1 FROM connection_writes WHERE execution_id=?').get(input.executionId))
        fail('connection-write-unknown', '此执行已发起过写入');
      const unknown = db
        .prepare(
          "SELECT 1 FROM connection_writes w JOIN tool_executions t ON t.execution_id=w.execution_id WHERE w.registration=? AND (w.status IN ('pending','unknown') OR (w.status='completed' AND t.status<>'succeeded')) LIMIT 1",
        )
        .get(input.registration ?? 'notion');
      if (unknown) fail('connection-write-in-progress', '存在未完成或待核对的写入，本次未发送');
      db.prepare(
        "INSERT INTO connection_writes(execution_id,run_id,connection_id,generation,request_hash,status,created_at,workspace_id,workspace_name,registration) VALUES(?,?,?,?,?,'pending',?,?,?,?)",
      ).run(
        input.executionId,
        input.runId,
        input.connectionId,
        input.generation,
        input.hash,
        input.createdAt,
        input.workspaceId ?? null,
        input.workspaceName ?? null,
        input.registration ?? 'notion',
      );
    },
    finishConnectionWrite(input) {
      if (!['completed', 'failed', 'unknown'].includes(input.status))
        fail('connection-write-invalid', '连接写入无效');
      db.prepare(
        "UPDATE connection_writes SET status=?,error_code=? WHERE execution_id=? AND status='pending'",
      ).run(input.status, input.code, input.executionId);
    },
    recoverConnectionWrites() {
      db.prepare(
        "UPDATE connection_writes SET status='unknown',error_code='connection-write-unknown' WHERE status='pending' OR (status='completed' AND EXISTS (SELECT 1 FROM tool_executions t WHERE t.execution_id=connection_writes.execution_id AND t.status<>'succeeded'))",
      ).run();
    },
    listUnresolvedConnectionWrites(registration) {
      reconcileFinishedWrites();
      return db
        .prepare(
          "SELECT w.execution_id AS executionId, t.input_json AS inputJson, w.created_at AS createdAt, w.workspace_id AS workspaceId, w.workspace_name AS workspaceName FROM connection_writes w JOIN tool_executions t ON t.execution_id=w.execution_id WHERE w.status='unknown' AND w.registration=? ORDER BY w.created_at,w.execution_id LIMIT 100",
        )
        .all(registration ?? 'notion')
        .map((row) => ({
          executionId: String(row['executionId']),
          inputJson: String(row['inputJson']),
          createdAt: Number(row['createdAt']),
          workspaceId: row['workspaceId'] == null ? null : String(row['workspaceId']),
          workspaceName: row['workspaceName'] == null ? null : String(row['workspaceName']),
        }));
    },
    resolveConnectionWrite(input) {
      if (!Number.isSafeInteger(input.resolvedAt) || input.resolvedAt <= 0)
        fail('connection-write-invalid', '核对时间无效');
      const updated = db
        .prepare(
          "UPDATE connection_writes SET status='resolved',resolved_at=? WHERE execution_id=? AND status='unknown' AND registration=?",
        )
        .run(input.resolvedAt, input.executionId, input.registration ?? 'notion');
      if (updated.changes !== 1) fail('connection-write-invalid', '待核对记录不存在或仍在执行');
    },
    getConnectionWriteStatus(executionId) {
      const row = db
        .prepare('SELECT status FROM connection_writes WHERE execution_id=?')
        .get(executionId);
      if (!row) return null;
      const status = row['status'];
      if (
        status !== 'pending' &&
        status !== 'completed' &&
        status !== 'failed' &&
        status !== 'unknown' &&
        status !== 'resolved'
      )
        fail('connection-write-invalid', '连接写入状态无效');
      return status;
    },
    beginConnectionRead(input) {
      const value = connectionRunBindingSchema.parse(
        JSON.parse(
          String(
            db
              .prepare(`SELECT payload FROM ${bindingTable(input.registration)} WHERE run_id=?`)
              .get(input.runId)?.['payload'] ?? 'null',
          ),
        ),
      );
      if (
        value.sessionId !== input.sessionId ||
        value.connectionId !== input.connectionId ||
        value.generation !== input.generation ||
        !['search', 'page', 'children'].includes(input.operation)
      )
        fail('connection-read-invalid', '连接读取无效');
      const group = groupExecution(value, input.registration, input.executionId);
      const spec = input.registration
        ? groupConnectorByRegistration(input.registration)
        : undefined;
      if (
        group &&
        (!input.groupReadPath ||
          !spec ||
          !spec.permitsRead(
            group.toolName,
            JSON.parse(group.inputJson),
            input.groupReadPath,
            groupHits.get(input.executionId)?.ids,
          ))
      )
        fail('connection-read-invalid', '群聊工具未获准读取此接口');
      db.prepare(
        'INSERT INTO connection_reads(id,run_id,execution_id,connection_id,generation,operation,status,created_at) VALUES(?,?,?,?,?,?,?,?)',
      ).run(
        input.id,
        input.runId,
        input.executionId,
        input.connectionId,
        input.generation,
        input.operation,
        'pending',
        input.createdAt,
      );
      if (
        group &&
        spec &&
        input.groupReadPath &&
        spec.isHitListRequest?.(group.toolName, input.groupReadPath.split('?')[0]!)
      )
        groupHits.set(input.executionId, {
          runId: input.runId,
          registration: spec.registration,
          readId: input.id,
          ids: new Set(),
        });
    },
    finishConnectionRead(input) {
      if (!['completed', 'failed'].includes(input.status))
        fail('connection-read-invalid', '连接读取无效');
      const finished = db
        .prepare(
          "UPDATE connection_reads SET status=?, error_code=? WHERE id=? AND status='pending' RETURNING execution_id",
        )
        .get(input.status, input.code, input.id);
      if (!groupHits.size) return;
      // A revoked scope can fail its final check after completion was already recorded.
      const row =
        finished ??
        (input.status === 'failed'
          ? db.prepare('SELECT execution_id FROM connection_reads WHERE id=?').get(input.id)
          : undefined);
      const hit = row && groupHits.get(String(row['execution_id']));
      if (hit?.readId === input.id)
        hit.ids = new Set(input.status === 'completed' ? input.groupHits?.slice(0, 10) : []);
    },
    recoverConnectionReads() {
      groupHits.clear();
      db.prepare(
        "UPDATE connection_reads SET status='unknown', error_code='connection-interrupted' WHERE status='pending'",
      ).run();
    },
    getConnectionState,
    saveConnectionState(input) {
      const state = connectionStateSchema.parse(input.state);
      const payload = JSON.stringify(state);
      if (state.revision !== input.expectedRevision + 1 || Buffer.byteLength(payload) > 1024 * 1024)
        fail('connection-state-invalid', '连接记录无效');
      db.exec('BEGIN IMMEDIATE');
      try {
        if (getConnectionState(input.registration).revision !== input.expectedRevision)
          fail('connection-state-conflict', '连接状态已变化');
        db.prepare(
          `INSERT INTO ${connectionStateTable(input.registration)}(singleton,payload) VALUES(1,?) ON CONFLICT(singleton) DO UPDATE SET payload=excluded.payload`,
        ).run(payload);
        db.exec('COMMIT');
        return state;
      } catch (error) {
        if (db.isTransaction) db.exec('ROLLBACK');
        throw error;
      }
    },
    bindConnectionRun(input, registration) {
      const value = connectionRunBindingSchema.parse(input);
      const run = db.prepare('SELECT session_id, status FROM runs WHERE run_id=?').get(value.runId);
      if (
        !run ||
        run['session_id'] !== value.sessionId ||
        !['queued', 'running', 'waiting'].includes(String(run['status']))
      )
        fail('connection-run-invalid', '运行已失效');
      db.prepare(
        `INSERT INTO ${bindingTable(registration)}(run_id,payload) VALUES(?,?) ON CONFLICT(run_id) DO NOTHING`,
      ).run(value.runId, JSON.stringify(value));
    },
    getConnectionRun(runId, registration) {
      const row = db
        .prepare(`SELECT payload FROM ${bindingTable(registration)} WHERE run_id=?`)
        .get(runId);
      return row ? connectionRunBindingSchema.parse(JSON.parse(String(row['payload']))) : null;
    },
    finishConnectionRun(runId, registration) {
      db.prepare(`DELETE FROM ${bindingTable(registration)} WHERE run_id=?`).run(runId);
      if (registration)
        for (const [id, hit] of groupHits)
          if (hit.runId === runId && hit.registration === registration) groupHits.delete(id);
    },
  };
}
