import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type {
  ExternalActivity,
  ExternalApproval,
  ExternalApprovalReview,
  ExternalRunClaim,
  SyncExternalWorkStore,
} from '../../application/ports/external-work-store.ts';
import type { BeginRun, FinishRun } from '../../harness/ports/run-store.ts';
import { externalWorkBindingSchema } from '../../shared/contracts/team-work.ts';
import { fail } from './errors.ts';
import { getActiveProject } from './workspaces.ts';

const id = z.string().min(1).max(128);
const nativeId = z.string().min(1).max(512);
const scopeSchema = z.object({ runId: id, generation: id }).strict();
const terminalSchema = z.enum(['completed', 'cancelled', 'failed']);
const decisionSchema = z.enum(['allow', 'deny', 'cancel']);
const exitSchema = z.enum(['tree-exited', 'not-started', 'system-restarted']);
const activitySchema = scopeSchema.extend({
  itemId: nativeId,
  summary: z.string().trim().min(1).max(1600),
  status: z.enum(['started', 'completed', 'failed']),
});
const fields = `a.approval_id AS approvalId,a.run_id AS runId,r.session_id AS sessionId,
  a.generation,a.request_id AS requestId,a.kind,a.summary,a.digest,a.expires_at AS expiresAt,a.state,a.decision`;
const approvalRows = `FROM external_work_approvals a JOIN external_work_runs r USING(run_id)`;
type ExternalAdmission = Pick<BeginRun, 'runId' | 'sessionId'> & {
  [K in Exclude<keyof BeginRun, 'runId' | 'sessionId' | 'attachments'>]?: BeginRun[K] | undefined;
} & { attachments?: unknown };

export function externalWorkAvailable(db: DatabaseSync) {
  return !!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='external_work_runs'").get();
}

export function consumeExternalWorkAuthorization(db: DatabaseSync, runId: string, value: string) {
  const authorizationId = id.parse(value);
  if (
    !db
      .prepare(
        'INSERT OR IGNORE INTO external_work_authorizations(authorization_id,run_id) VALUES (?,?)',
      )
      .run(authorizationId, runId).changes
  )
    fail('external-work-confirmation-consumed', '本轮执行确认已使用');
}

export function checkExternalWorkAuthorizationRetry(
  db: DatabaseSync,
  input: ExternalAdmission,
  runId: string,
) {
  if (!externalWorkAvailable(db)) return;
  const stored = db
    .prepare('SELECT authorization_id FROM external_work_authorizations WHERE run_id=?')
    .get(runId);
  if (Boolean(stored?.authorization_id) !== Boolean(input.externalAuthorizationId))
    fail('request-key-conflict', '重复请求的外部执行确认不一致');
}

export function getExternalWorkBinding(db: DatabaseSync, sessionId: string) {
  if (!externalWorkAvailable(db)) return null;
  const record = db
    .prepare('SELECT binding,native_session_id FROM external_work_sessions WHERE session_id=?')
    .get(id.parse(sessionId));
  return record
    ? externalWorkBindingSchema.parse({
        ...JSON.parse(String(record.binding)),
        nativeSessionId: record.native_session_id,
      })
    : null;
}

export function verifyExternalWorkAdmission(
  db: DatabaseSync,
  input: ExternalAdmission,
  previousRunId?: string,
) {
  const existing = getExternalWorkBinding(db, input.sessionId);
  const binding = input.externalWorkBinding;
  if (!binding) {
    if (existing) fail('external-work-route-required', '该会话必须使用已绑定的外部执行器');
    if (input.externalAuthorizationId && !input.teamWorkSelection?.external)
      fail('external-work-confirmation-invalid', '本轮没有对应的外部执行选择');
    return;
  }
  if (!externalWorkAvailable(db)) fail('external-work-unavailable', '外部执行记录未就绪');
  if (
    input.conversationMode !== 'work' ||
    input.permissionMode !== 'full' ||
    input.modelRef ||
    input.origin ||
    input.queuedInput ||
    input.teamGroupReply ||
    input.teamWorkSelection ||
    input.agentTaskId ||
    input.characterId ||
    input.conversationCommand ||
    input.notificationExecutions ||
    input.inputContext ||
    input.attachments ||
    input.source === 'command-notification' ||
    input.workspaceId !== binding.workspaceId ||
    input.workspaceRoot !== binding.workspaceRoot ||
    (input.projectRevision !== undefined && input.projectRevision !== binding.projectRevision) ||
    (input.teamWorkTaskId ? input.externalAuthorizationId : !input.externalAuthorizationId)
  )
    fail('external-work-admission', '外部执行授权、会话与项目绑定不一致');

  if (previousRunId) {
    const accepted = db
      .prepare(
        `SELECT x.project_key,r.source,t.task_id FROM external_work_runs x
        JOIN runs r USING(run_id)
        LEFT JOIN team_work_tasks t ON t.work_run_id=x.run_id
        JOIN external_work_authorizations a ON a.run_id=coalesce(t.source_run_id,x.run_id)
        WHERE x.run_id=? AND x.session_id=? AND r.session_id=x.session_id`,
      )
      .get(previousRunId, input.sessionId);
    // The provider may register the account and native session after this retry read its binding.
    if (
      !accepted ||
      !existing ||
      accepted.source !== (input.source ?? 'user') ||
      accepted.task_id !== (input.teamWorkTaskId ?? null) ||
      accepted.project_key !== binding.projectKey ||
      existing.projectKey !== binding.projectKey ||
      existing.workspaceId !== binding.workspaceId ||
      existing.workspaceRoot !== binding.workspaceRoot ||
      existing.projectRevision !== binding.projectRevision ||
      JSON.stringify(existing.selection) !== JSON.stringify(binding.selection)
    )
      fail('request-key-conflict', '重复请求的外部执行来源、授权或项目绑定不一致');
    return;
  }

  const project = getActiveProject(db, binding.workspaceId, 'work');
  if (
    !project ||
    project.root !== binding.workspaceRoot ||
    project.revision !== binding.projectRevision
  )
    fail('team-work-project', '工作项目已变化或不可用');
  if (
    existing
      ? JSON.stringify(existing) !== JSON.stringify(binding)
      : !input.teamWorkTaskId || binding.nativeSessionId !== null
  )
    fail('external-work-admission', '外部执行授权、会话与项目绑定不一致');
}

export function bindExternalWorkRun(db: DatabaseSync, input: ExternalAdmission) {
  const binding = input.externalWorkBinding;
  if (!binding) return;
  if (input.teamWorkTaskId) {
    db.prepare('INSERT INTO external_work_sessions(session_id,binding) VALUES (?,?)').run(
      input.sessionId,
      JSON.stringify(binding),
    );
  } else if (input.externalAuthorizationId) {
    consumeExternalWorkAuthorization(db, input.runId, input.externalAuthorizationId);
  }
  db.prepare('INSERT INTO external_work_runs(run_id,session_id,project_key) VALUES (?,?,?)').run(
    input.runId,
    input.sessionId,
    binding.projectKey,
  );
}

function closeApprovals(db: DatabaseSync, runId: string) {
  db.prepare(
    `UPDATE external_work_approvals SET state=CASE WHEN state='responding' THEN 'unknown' ELSE 'expired' END
    WHERE run_id=? AND state IN ('pending','decided','responding')`,
  ).run(runId);
}

export function finishExternalWorkRun(
  db: DatabaseSync,
  input: Pick<FinishRun, 'runId' | 'status'>,
) {
  if (!externalWorkAvailable(db)) return;
  const record = db.prepare('SELECT * FROM external_work_runs WHERE run_id=?').get(input.runId);
  if (!record) return;
  if (
    (input.status === 'completed' &&
      (record.native_terminal !== 'completed' ||
        !record.exit_evidence ||
        record.stop_requested_at !== null)) ||
    (input.status === 'cancelled' && record.generation !== null && !record.exit_evidence)
  )
    fail('external-work-outcome-unconfirmed', '外部执行终态或进程退场未获确认');
  closeApprovals(db, input.runId);
}

export function interruptExternalWorkRun(db: DatabaseSync, runId: string) {
  if (externalWorkAvailable(db)) closeApprovals(db, runId);
}

export function createExternalWorkRepositories(
  db: DatabaseSync,
  transact: <T>(action: () => T) => T,
): SyncExternalWorkStore {
  function lookupApproval(approvalId: string) {
    return (
      (db
        .prepare(`SELECT ${fields} ${approvalRows} WHERE a.approval_id=?`)
        .get(approvalId) as unknown as ExternalApproval | undefined) ?? null
    );
  }

  return {
    getExternalWorkBinding: (sessionId) => getExternalWorkBinding(db, sessionId),
    findExternalWorkRun(value) {
      const input = z
        .object({
          sessionId: id,
          requestKey: id,
          content: z.string().max(1_048_576),
        })
        .strict()
        .parse(value);
      const row = db
        .prepare(
          `SELECT r.run_id,m.content,a.authorization_id FROM external_work_runs x
        JOIN runs r USING(run_id) JOIN messages m ON m.message_id=r.input_message_id
        LEFT JOIN external_work_authorizations a USING(run_id) WHERE r.session_id=? AND r.request_key=?`,
        )
        .get(input.sessionId, input.requestKey);
      if (!row) return null;
      if (row.content !== input.content || !row.authorization_id)
        fail('request-key-conflict', '重复请求的正文或外部执行确认不一致');
      return String(row.run_id);
    },
    claimExternalRun(value) {
      const input = scopeSchema
        .extend({ hostId: id.optional(), bootedAt: z.number().int().positive().optional() })
        .refine(({ hostId, bootedAt }) => bootedAt === undefined || !!hostId)
        .parse(value);
      return transact(() => {
        const record = db
          .prepare(
            `SELECT x.project_key,x.generation,x.stop_requested_at,r.status
          FROM external_work_runs x JOIN runs r USING(run_id) WHERE x.run_id=?`,
          )
          .get(input.runId);
        if (
          !record ||
          record.status !== 'running' ||
          record.generation !== null ||
          record.stop_requested_at !== null
        )
          return false;
        if (
          db
            .prepare(
              `SELECT 1 FROM external_work_runs WHERE project_key=?
          AND generation IS NOT NULL AND exit_evidence IS NULL`,
            )
            .get(record.project_key!)
        )
          return false;
        return !!db
          .prepare(
            'UPDATE external_work_runs SET generation=?,launch_intended_at=?,host_id=?,host_boot_at=? WHERE run_id=?',
          )
          .run(
            input.generation,
            Date.now(),
            input.hostId ?? null,
            input.bootedAt ?? null,
            input.runId,
          ).changes;
      });
    },
    listExternalRunClaims() {
      return (
        db
          .prepare(
            `SELECT run_id AS runId,generation,launch_intended_at AS launchIntendedAt,
        process_identity AS processIdentity,(stop_requested_at IS NOT NULL) AS stopRequested,
        host_id AS hostId,host_boot_at AS bootedAt
        FROM external_work_runs WHERE generation IS NOT NULL AND exit_evidence IS NULL`,
          )
          .all() as unknown as (Omit<ExternalRunClaim, 'stopRequested'> & {
          stopRequested: number;
        })[]
      ).map((entry) => ({ ...entry, stopRequested: !!entry.stopRequested }));
    },
    recordExternalActivity(value) {
      const input = activitySchema.parse(value);
      return transact(() => {
        const owner = db
          .prepare(
            `SELECT x.session_id FROM external_work_runs x JOIN runs r USING(run_id)
          WHERE x.run_id=? AND x.generation=? AND x.process_identity IS NOT NULL
          AND x.stop_requested_at IS NULL AND x.native_terminal IS NULL AND x.exit_evidence IS NULL
          AND r.status='running'`,
          )
          .get(input.runId, input.generation);
        if (!owner) return false;
        const accepted = db
          .prepare(
            `INSERT INTO external_work_activities
          (activity_id,run_id,generation,item_id,summary,status) VALUES (?,?,?,?,?,?)
          ON CONFLICT(run_id,generation,item_id) DO UPDATE SET summary=excluded.summary,status=excluded.status
          WHERE external_work_activities.status='started'`,
          )
          .run(
            randomUUID(),
            input.runId,
            input.generation,
            input.itemId,
            input.summary,
            input.status,
          );
        if (!accepted.changes) return false;
        db.prepare(
          `DELETE FROM external_work_activities WHERE rowid IN (
          SELECT a.rowid FROM external_work_activities a JOIN external_work_runs r USING(run_id)
          WHERE r.session_id=? ORDER BY a.rowid DESC LIMIT -1 OFFSET 128)`,
        ).run(owner.session_id!);
        return true;
      });
    },
    listExternalActivities(sessionId) {
      return (
        db
          .prepare(
            `SELECT a.activity_id AS id,a.summary,a.status FROM external_work_activities a
        JOIN external_work_runs r USING(run_id) WHERE r.session_id=? ORDER BY a.rowid DESC LIMIT 16`,
          )
          .all(id.parse(sessionId)) as unknown as ExternalActivity[]
      )
        .reverse()
        .map((row) => ({ ...row }));
    },
    recordExternalProcess(value) {
      const input = scopeSchema.extend({ identity: z.string().min(1).max(4096) }).parse(value);
      return !!db
        .prepare(
          `UPDATE external_work_runs SET process_identity=? WHERE run_id=? AND generation=?
        AND (process_identity IS NULL OR process_identity=?) AND stop_requested_at IS NULL AND native_terminal IS NULL
        AND exit_evidence IS NULL AND EXISTS(SELECT 1 FROM runs WHERE run_id=? AND status='running')`,
        )
        .run(input.identity, input.runId, input.generation, input.identity, input.runId).changes;
    },
    recordExternalPrompt(value) {
      const input = scopeSchema
        .extend({ nativeSessionId: nativeId, accountId: nativeId.nullable().optional() })
        .parse(value);
      return transact(() => {
        const row = db
          .prepare(
            `SELECT x.session_id,s.native_session_id,json_extract(s.binding,'$.accountId') AS account_id FROM external_work_runs x
          JOIN runs r USING(run_id) JOIN external_work_sessions s ON s.session_id=x.session_id
          WHERE x.run_id=? AND x.generation=? AND x.process_identity IS NOT NULL AND x.prompt_intended_at IS NULL
          AND x.stop_requested_at IS NULL AND x.native_terminal IS NULL AND x.exit_evidence IS NULL AND r.status='running'`,
          )
          .get(input.runId, input.generation);
        if (
          !row ||
          (row.native_session_id !== null &&
            (row.native_session_id !== input.nativeSessionId ||
              row.account_id === null ||
              row.account_id !== input.accountId)) ||
          (row.account_id !== null && row.account_id !== input.accountId)
        )
          return false;
        if (row.native_session_id === null)
          db.prepare(
            `UPDATE external_work_sessions SET native_session_id=?,binding=json_set(binding,'$.accountId',?) WHERE session_id=?`,
          ).run(input.nativeSessionId, input.accountId ?? null, row.session_id!);
        return !!db
          .prepare('UPDATE external_work_runs SET prompt_intended_at=? WHERE run_id=?')
          .run(Date.now(), input.runId).changes;
      });
    },
    recordExternalTurn(value) {
      const input = scopeSchema.extend({ nativeTurnId: nativeId }).parse(value);
      if (
        !db
          .prepare(
            `UPDATE external_work_runs SET native_turn_id=? WHERE run_id=? AND generation=?
        AND prompt_intended_at IS NOT NULL AND (native_turn_id IS NULL OR native_turn_id=?) AND exit_evidence IS NULL`,
          )
          .run(input.nativeTurnId, input.runId, input.generation, input.nativeTurnId).changes
      )
        fail('external-work-turn-mismatch', '外部任务轮次不一致');
    },
    recordExternalTerminal(value) {
      const input = scopeSchema.extend({ terminal: terminalSchema }).parse(value);
      return transact(() => {
        const record = db
          .prepare(
            'SELECT native_terminal,stop_requested_at,prompt_intended_at FROM external_work_runs WHERE run_id=? AND generation=?',
          )
          .get(input.runId, input.generation);
        if (!record) fail('external-work-generation', '外部运行代次不一致');
        if (input.terminal === 'completed' && record.prompt_intended_at === null)
          fail('external-work-terminal-unexpected', '外部运行没有已登记的提示发送');
        if (record.native_terminal === null)
          db.prepare('UPDATE external_work_runs SET native_terminal=? WHERE run_id=?').run(
            input.terminal,
            input.runId,
          );
        closeApprovals(db, input.runId);
        return record.stop_requested_at !== null
          ? 'cancelled'
          : terminalSchema.parse(record.native_terminal ?? input.terminal);
      });
    },
    recordExternalExit(value) {
      const input = scopeSchema
        .extend({
          evidence: exitSchema,
          hostId: id.optional(),
          bootedAt: z.number().int().positive().optional(),
        })
        .parse(value);
      transact(() => {
        if (input.evidence === 'system-restarted') {
          const old = db
            .prepare(
              `SELECT host_id,host_boot_at,launch_intended_at FROM external_work_runs
            WHERE run_id=? AND generation=?`,
            )
            .get(input.runId, input.generation);
          if (
            !old ||
            !input.hostId ||
            !input.bootedAt ||
            !old.host_boot_at ||
            old.host_id !== input.hostId ||
            input.bootedAt <= Math.max(Number(old.host_boot_at), Number(old.launch_intended_at))
          )
            fail('external-work-exit-conflict', '外部进程退场证据不一致');
        }
        if (
          !db
            .prepare(
              `UPDATE external_work_runs SET exit_evidence=? WHERE run_id=? AND generation=?
          AND (exit_evidence IS NULL OR exit_evidence=?)${input.evidence === 'not-started' ? ' AND prompt_intended_at IS NULL' : ''}`,
            )
            .run(input.evidence, input.runId, input.generation, input.evidence).changes
        )
          fail('external-work-exit-conflict', '外部进程退场证据不一致');
        closeApprovals(db, input.runId);
      });
    },
    requestExternalRunStop(value) {
      const runId = id.parse(value);
      return transact(() => {
        const record = db
          .prepare(
            `SELECT x.native_terminal,x.stop_requested_at,r.status FROM external_work_runs x
          JOIN runs r USING(run_id) WHERE x.run_id=?`,
          )
          .get(runId);
        if (
          !record ||
          record.status !== 'running' ||
          (record.native_terminal !== null && record.stop_requested_at === null)
        )
          return 'terminal';
        db.prepare(
          'UPDATE external_work_runs SET stop_requested_at=coalesce(stop_requested_at,?) WHERE run_id=?',
        ).run(Date.now(), runId);
        closeApprovals(db, runId);
        return 'stop';
      });
    },
    createExternalApproval(value) {
      const input = scopeSchema
        .extend({
          requestId: nativeId,
          kind: z.enum(['command', 'file', 'network', 'permission', 'tool']),
          summary: z.string().min(1).max(8192),
          digest: z.string().min(1).max(128),
          expiresAt: z.number().int(),
        })
        .parse(value);
      return transact(() => {
        if (
          input.expiresAt <= Date.now() ||
          !db
            .prepare(
              `SELECT 1 FROM external_work_runs x JOIN runs r USING(run_id)
          WHERE x.run_id=? AND x.generation=? AND x.process_identity IS NOT NULL AND x.stop_requested_at IS NULL AND x.native_terminal IS NULL AND x.exit_evidence IS NULL
          AND r.status='running'`,
            )
            .get(input.runId, input.generation)
        )
          return null;
        const approvalId = randomUUID();
        const inserted = db
          .prepare(
            `INSERT OR IGNORE INTO external_work_approvals
          (approval_id,run_id,generation,request_id,kind,summary,digest,expires_at,state) VALUES (?,?,?,?,?,?,?,?,'pending')`,
          )
          .run(
            approvalId,
            input.runId,
            input.generation,
            input.requestId,
            input.kind,
            input.summary,
            input.digest,
            input.expiresAt,
          );
        return inserted.changes ? lookupApproval(approvalId) : null;
      });
    },
    listExternalApprovals(sessionId) {
      return db
        .prepare(
          `SELECT ${fields} ${approvalRows} WHERE r.session_id=? AND a.state='pending' AND a.expires_at>? ORDER BY a.rowid`,
        )
        .all(id.parse(sessionId), Date.now()) as unknown as ExternalApproval[];
    },
    getExternalApproval(approvalId) {
      return (
        (db
          .prepare(
            `SELECT ${fields},
              json_extract(s.binding,'$.selection.agentId') AS agentId,
              json_extract(s.binding,'$.workspaceRoot') AS workspaceRoot
            ${approvalRows}
            JOIN external_work_sessions s ON s.session_id=r.session_id WHERE a.approval_id=?`,
          )
          .get(id.parse(approvalId)) as unknown as ExternalApprovalReview | undefined) ?? null
      );
    },
    decideExternalApproval(value) {
      const input = z
        .object({
          approvalId: id,
          generation: id,
          digest: z.string().min(1).max(128),
          decision: decisionSchema,
        })
        .strict()
        .parse(value);
      return transact(() => {
        if (
          !db
            .prepare(
              `UPDATE external_work_approvals SET state='decided',decision=?
          WHERE approval_id=? AND generation=? AND digest=? AND state='pending' AND expires_at>?`,
            )
            .run(input.decision, input.approvalId, input.generation, input.digest, Date.now())
            .changes
        )
          fail('approval-expired', '外部审批已失效');
        return lookupApproval(input.approvalId)!;
      });
    },
    claimExternalApprovalResponse(value) {
      const input = scopeSchema.extend({ approvalId: id }).parse(value);
      return transact(() => {
        if (
          !db
            .prepare(
              `UPDATE external_work_approvals SET state='responding'
          WHERE approval_id=? AND run_id=? AND generation=? AND state='decided' AND expires_at>?`,
            )
            .run(input.approvalId, input.runId, input.generation, Date.now()).changes
        )
          return null;
        return lookupApproval(input.approvalId)?.decision ?? null;
      });
    },
    settleExternalApproval(value) {
      const input = scopeSchema
        .extend({ approvalId: id, state: z.enum(['settled', 'unknown', 'expired']) })
        .parse(value);
      db.prepare(
        `UPDATE external_work_approvals SET state=? WHERE approval_id=? AND run_id=? AND generation=?
        AND ((?='expired' AND state IN ('pending','decided')) OR state='responding')`,
      ).run(input.state, input.approvalId, input.runId, input.generation, input.state);
    },
  };
}
