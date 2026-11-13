import type { DatabaseSync } from 'node:sqlite';
import {
  mcpServerSchema,
  mcpBindingSchema,
  mcpBindingWriteSchema,
  mcpSnapshotSchema,
  mcpResultSchema,
  mcpApprovalTarget,
  McpError,
  type McpSnapshot,
  type McpCall,
  type McpResult,
  type McpCallState,
} from '../../shared/contracts/mcp.ts';
import type { SyncMcpStore } from '../../application/ports/mcp-store.ts';

const available = (db: DatabaseSync) =>
  Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='mcp_calls'").get());
function server(db: DatabaseSync, id: string) {
  const row = db.prepare('SELECT data FROM mcp_servers WHERE server_id=?').get(id);
  return row ? mcpServerSchema.parse(JSON.parse(String(row.data))) : null;
}
function binding(db: DatabaseSync, snapshot: Pick<McpSnapshot, 'serverId' | 'workspaceId'>) {
  const row = db
    .prepare('SELECT data FROM mcp_bindings WHERE server_id=? AND workspace_id=?')
    .get(snapshot.serverId, snapshot.workspaceId);
  return row ? mcpBindingSchema.parse(JSON.parse(String(row.data))) : null;
}
export function assertMcpSnapshot(db: DatabaseSync, snapshot: McpSnapshot) {
  const s = server(db, snapshot.serverId),
    b = binding(db, snapshot);
  const tool = s?.tools.find(
    (t) => t.name === snapshot.toolName && t.modelName === snapshot.modelName,
  );
  const enabled = b?.tools.find(
    (t) => t.name === snapshot.toolName && t.hash === snapshot.definitionHash,
  );
  if (
    !s ||
    s.removed ||
    !b?.enabled ||
    s.revision !== snapshot.configRevision ||
    s.credentialVersion !== snapshot.credentialVersion ||
    s.catalogRevision !== snapshot.catalogRevision ||
    s.generation !== snapshot.generation ||
    s.url !== snapshot.url ||
    b.revision !== snapshot.bindingRevision ||
    tool?.hash !== snapshot.definitionHash ||
    !enabled ||
    enabled.readOnly !== snapshot.readOnly
  )
    throw new McpError('mcp-config-changed');
}
/** Called inside the owning run transaction; never performs network operations. */
export function settleMcpCalls(db: DatabaseSync, runId?: string) {
  if (!available(db)) return;
  db.prepare(
    `UPDATE mcp_calls SET status=CASE WHEN json_extract(snapshot,'$.readOnly') THEN 'failed' ELSE 'unknown' END,
    dispatch_active=0, revision=revision+1,
    error=CASE WHEN json_extract(snapshot,'$.readOnly') THEN 'mcp-call-failed' ELSE 'mcp-result-unknown' END
    WHERE status IN ('pending','responded') ${runId ? 'AND run_id=?' : ''}`,
  ).run(...(runId ? [runId] : []));
  db.prepare(`UPDATE mcp_calls SET dispatch_active=0 WHERE ${runId ? 'run_id=?' : '1=1'}`).run(
    ...(runId ? [runId] : []),
  );
  // Generic run recovery treats in-flight tools as unknown. Explicit read-only MCP
  // calls have a known no-write classification and must remain ordinary failures.
  db.prepare(
    `UPDATE tool_executions SET status='failed',error_code='mcp-call-failed',finished_at=?
    WHERE status='running' AND execution_id IN (SELECT execution_id FROM mcp_calls
    WHERE status='failed' AND json_extract(snapshot,'$.readOnly')=1 ${runId ? 'AND run_id=?' : ''})`,
  ).run(Date.now(), ...(runId ? [runId] : []));
}
/** Atomic with finishTool: a response alone must never release the write gate. */
export function confirmMcpResult(db: DatabaseSync, executionId: string, result: McpResult) {
  const row = db.prepare('SELECT * FROM mcp_calls WHERE execution_id=?').get(executionId);
  if (
    !row ||
    row.status !== 'responded' ||
    row.dispatch_active !== 1 ||
    row.result_json !== JSON.stringify(result)
  )
    throw new McpError('mcp-result-unknown');
  const snapshot = mcpSnapshotSchema.parse(JSON.parse(String(row.snapshot)));
  if (
    snapshot.serverId !== result.serverId ||
    snapshot.toolName !== result.toolName ||
    snapshot.definitionHash !== result.definitionHash
  )
    throw new McpError('mcp-result-unknown');
  db.prepare(
    "UPDATE mcp_calls SET status='completed',dispatch_active=0,revision=revision+1 WHERE execution_id=? AND status='responded'",
  ).run(executionId);
}

export function createMcpRepositories(
  db: DatabaseSync,
  transact: <T>(action: () => T) => T,
): SyncMcpStore {
  return {
    listMcpServers() {
      return db
        .prepare('SELECT data FROM mcp_servers')
        .all()
        .map((r) => mcpServerSchema.parse(JSON.parse(String(r.data))));
    },
    saveMcpServer({ server: value, expectedRevision }) {
      const next = mcpServerSchema.parse(value);
      transact(() => {
        const current = server(db, next.serverId);
        if (
          (current?.revision ?? 0) !== expectedRevision ||
          next.revision !== expectedRevision + 1 ||
          current?.removed
        )
          throw new McpError('mcp-config-changed');
        db.prepare(
          "UPDATE tool_approvals SET status='expired' WHERE kind='mcp-tool' AND status='pending' AND json_extract(path,'$.serverId')=?",
        ).run(next.serverId);
        for (const row of db
          .prepare('SELECT data FROM mcp_bindings WHERE server_id=?')
          .all(next.serverId)) {
          const b = mcpBindingSchema.parse(JSON.parse(String(row.data)));
          b.revision++;
          if (next.removed) {
            b.enabled = false;
            b.tools = [];
          }
          b.tools = b.tools
            .filter((t) => next.tools.some((d) => d.name === t.name && d.hash === t.hash))
            .map((t) => ({ ...t, readOnly: false }));
          db.prepare('UPDATE mcp_bindings SET data=? WHERE server_id=? AND workspace_id=?').run(
            JSON.stringify(b),
            b.serverId,
            b.workspaceId,
          );
        }
        db.prepare(
          'INSERT INTO mcp_servers(server_id,data) VALUES(?,?) ON CONFLICT(server_id) DO UPDATE SET data=excluded.data',
        ).run(next.serverId, JSON.stringify(next));
      });
    },
    publishMcpCatalog({ serverId, expectedRevision, generation, tools }) {
      return transact(() => {
        const s = server(db, serverId);
        if (!s || s.removed || s.revision !== expectedRevision)
          throw new McpError('mcp-config-changed');
        const changed = JSON.stringify(s.tools) !== JSON.stringify(tools);
        const next = mcpServerSchema.parse({
          ...s,
          tools,
          generation,
          revision: s.revision + Number(changed),
          catalogRevision: s.catalogRevision + Number(changed),
        });
        db.prepare('UPDATE mcp_servers SET data=? WHERE server_id=?').run(
          JSON.stringify(next),
          serverId,
        );
        // A changed definition cannot retain enablement or a read-only trust decision.
        if (changed) {
          for (const row of db
            .prepare('SELECT data FROM mcp_bindings WHERE server_id=?')
            .all(serverId)) {
            const b = mcpBindingSchema.parse(JSON.parse(String(row.data)));
            b.tools = b.tools.filter((t) =>
              tools.some((n) => n.name === t.name && n.hash === t.hash),
            );
            b.revision++;
            db.prepare('UPDATE mcp_bindings SET data=? WHERE server_id=? AND workspace_id=?').run(
              JSON.stringify(b),
              serverId,
              b.workspaceId,
            );
          }
        }
        return next;
      });
    },
    disconnectMcpServer({ serverId, generation }) {
      transact(() => {
        const s = server(db, serverId);
        if (s?.generation === generation)
          db.prepare('UPDATE mcp_servers SET data=? WHERE server_id=?').run(
            JSON.stringify({ ...s, generation: null }),
            serverId,
          );
      });
    },
    listMcpBindings() {
      return db
        .prepare('SELECT data FROM mcp_bindings')
        .all()
        .map((r) => mcpBindingSchema.parse(JSON.parse(String(r.data))));
    },
    saveMcpBinding(value) {
      const { serverRevision, ...b } = mcpBindingWriteSchema.parse(value);
      transact(() => {
        const s = server(db, b.serverId),
          previous = binding(db, b);
        if (
          !s ||
          s.removed ||
          s.revision !== serverRevision ||
          (previous?.revision ?? 0) !== b.revision ||
          b.tools.some((t) => !s.tools.some((d) => d.name === t.name && d.hash === t.hash))
        )
          throw new McpError('mcp-config-changed');
        if (new Set(b.tools.map((t) => t.name)).size !== b.tools.length)
          throw new McpError('mcp-invalid-input');
        const others = db
          .prepare('SELECT data FROM mcp_bindings WHERE workspace_id=? AND server_id<>?')
          .all(b.workspaceId, b.serverId)
          .map((r) => mcpBindingSchema.parse(JSON.parse(String(r.data))));
        if (
          others.reduce(
            (n, v) => n + (v.enabled && !server(db, v.serverId)?.removed ? v.tools.length : 0),
            b.enabled ? b.tools.length : 0,
          ) > 64
        )
          throw new McpError('mcp-too-many-tools');
        db.prepare(
          'INSERT INTO mcp_bindings(server_id,workspace_id,data) VALUES(?,?,?) ON CONFLICT(server_id,workspace_id) DO UPDATE SET data=excluded.data',
        ).run(b.serverId, b.workspaceId, JSON.stringify({ ...b, revision: b.revision + 1 }));
      });
    },
    beginMcpCall({ executionId, runId, snapshot: value }) {
      const snapshot = mcpSnapshotSchema.parse(value);
      return transact(() => {
        if (db.prepare('SELECT 1 FROM mcp_calls WHERE execution_id=?').get(executionId))
          return false;
        assertMcpSnapshot(db, snapshot);
        const row = db
          .prepare(
            `SELECT t.input_json,r.session_id FROM tool_executions t JOIN runs r ON r.run_id=t.run_id
          JOIN sessions s ON s.session_id=r.session_id WHERE t.execution_id=? AND t.run_id=? AND t.name=? AND t.status='running'
          AND r.status='running' AND r.workspace_id=? AND s.conversation_mode='work'
          AND NOT EXISTS(SELECT 1 FROM side_chats c WHERE c.side_session_id=s.session_id)
          AND NOT EXISTS(SELECT 1 FROM subagent_tasks a WHERE a.child_session_id=s.session_id)`,
          )
          .get(executionId, runId, snapshot.modelName, snapshot.workspaceId);
        if (!row) throw new McpError('mcp-unavailable');
        const approval = db
          .prepare(
            "SELECT automatic FROM tool_approvals WHERE execution_id=? AND kind='mcp-tool' AND path=? AND input_json=? AND status='approved'",
          )
          .get(executionId, mcpApprovalTarget(snapshot), String(row.input_json));
        if (!approval) throw new McpError('mcp-approval-denied');
        if (approval.automatic && !snapshot.readOnly) {
          const policy = db
            .prepare('SELECT permission_mode FROM tool_execution_policies WHERE execution_id=?')
            .get(executionId);
          if (policy?.permission_mode !== 'full') throw new McpError('mcp-approval-denied');
        }
        if (
          !snapshot.readOnly &&
          db
            .prepare(
              "SELECT 1 FROM mcp_calls WHERE status IN ('pending','responded','unknown') AND json_extract(snapshot,'$.readOnly')=0 LIMIT 1",
            )
            .get()
        )
          throw new McpError('mcp-write-blocked');
        db.prepare(
          "INSERT INTO mcp_calls(execution_id,run_id,snapshot,input_json,status,created_at) VALUES(?,?,?,?,'pending',?)",
        ).run(executionId, runId, JSON.stringify(snapshot), String(row.input_json), Date.now());
        return true;
      });
    },
    finishMcpCall({ executionId, generation, status, result, error }) {
      transact(() => {
        const row = db.prepare('SELECT * FROM mcp_calls WHERE execution_id=?').get(executionId);
        if (
          !row ||
          row.dispatch_active !== 1 ||
          JSON.parse(String(row.snapshot)).generation !== generation
        )
          return;
        if (row.status !== 'pending') return;
        const active = db
          .prepare(
            "SELECT 1 FROM tool_executions t JOIN runs r ON r.run_id=t.run_id WHERE t.execution_id=? AND t.status='running' AND r.status='running'",
          )
          .get(executionId);
        if (status === 'responded' && !active) return;
        const snapshot = mcpSnapshotSchema.parse(JSON.parse(String(row.snapshot)));
        if (status === 'failed' && !snapshot.readOnly) throw new McpError('mcp-result-unknown');
        db.prepare(
          'UPDATE mcp_calls SET status=?,result_json=?,error=?,dispatch_active=?,revision=revision+1 WHERE execution_id=?',
        ).run(
          status,
          result ? JSON.stringify(mcpResultSchema.parse(result)) : null,
          error?.slice(0, 256) ?? null,
          status === 'responded' ? 1 : 0,
          executionId,
        );
      });
    },
    getMcpCallStatus(executionId) {
      return (
        (db.prepare('SELECT status FROM mcp_calls WHERE execution_id=?').get(executionId)
          ?.status as McpCallState | undefined) ?? null
      );
    },
    listMcpUnresolved() {
      return db
        .prepare(
          "SELECT * FROM mcp_calls WHERE status IN ('pending','responded','unknown') ORDER BY created_at DESC LIMIT 100",
        )
        .all()
        .map((r) => ({
          executionId: String(r.execution_id),
          runId: String(r.run_id),
          snapshot: mcpSnapshotSchema.parse(JSON.parse(String(r.snapshot))),
          input: JSON.parse(String(r.input_json)) as McpCall['input'],
          status: r.status as McpCallState,
          createdAt: Number(r.created_at),
          error: r.error as string | null,
          resolution: r.resolution as string | null,
          revision: Number(r.revision),
        }));
    },
    resolveMcpCall({ executionId, expectedRevision, conclusion, note }) {
      transact(() => {
        if (!['applied', 'not-applied'].includes(conclusion) || !note.trim() || note.length > 2000)
          throw new McpError('mcp-invalid-input');
        const changed = db
          .prepare(
            "UPDATE mcp_calls SET status='resolved',resolution=?,revision=revision+1 WHERE execution_id=? AND revision=? AND status='unknown' AND dispatch_active=0",
          )
          .run(
            JSON.stringify({ conclusion, note, at: Date.now() }),
            executionId,
            expectedRevision,
          ).changes;
        if (changed !== 1) throw new McpError('mcp-resolution-stale');
      });
    },
    settleMcpCalls(runId) {
      transact(() => settleMcpCalls(db, runId));
    },
  };
}
