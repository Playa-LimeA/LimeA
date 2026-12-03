import { createCommandLifecycleRepositories } from './command-lifecycle.ts';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { CommandStore } from '../../harness/ports/command-store.ts';
import {
  COMMAND_GLOBAL_CAPACITY,
  COMMAND_SESSION_CAPACITY,
  commandStatusSchema,
  cleanupStateSchema,
  shellSnapshotSchema,
  shellCatalogSchema,
  shellDialectSchema,
  type CommandRecord,
} from '../../shared/contracts/commands.ts';
import { fail } from './errors.ts';
import { permissionModeSchema } from '../../shared/contracts/workspaces.ts';

const id = z.string().min(1).max(192);
const recordSchema = z
  .object({
    executionId: id,
    sessionId: id,
    originRunId: id,
    workspaceId: id.nullable(),
    cwd: z.string().min(1).max(4096),
    permissionMode: z.enum(['request', 'auto', 'full']),
    command: z.string().min(1).max(12000),
    shell: shellSnapshotSchema,
    status: commandStatusSchema,
    jobId: id.nullable(),
    pid: z.number().int().positive().nullable(),
    processIdentity: z.string().max(4096).nullable(),
    stdoutPath: z.string().min(1).max(4096),
    stderrPath: z.string().min(1).max(4096),
    logVersion: id,
    stdoutIdentity: z.string().max(256).nullable(),
    stderrIdentity: z.string().max(256).nullable(),
    stdoutBytes: z.number().int().nonnegative(),
    stderrBytes: z.number().int().nonnegative(),
    stdoutSaved: z.number().int().nonnegative(),
    stderrSaved: z.number().int().nonnegative(),
    captureTruncated: z.boolean(),
    cleanupState: cleanupStateSchema,
    exitCode: z.number().int().nullable(),
    terminationReason: z.string().max(128).nullable(),
    startedAt: z.number().nonnegative(),
    finishedAt: z.number().nonnegative().nullable(),
    deadlineAt: z.number().nonnegative().nullable(),
    completionPolicy: z.enum(['required', 'detached']).optional(),
    resultVersion: id.optional(),
    noticeReadAt: z.number().nonnegative().nullable().optional(),
    legacyNotice: z.boolean().optional(),
    foregroundWaitMs: z.number().nonnegative(),
    policyVersion: z.string().min(1).max(192),
    environment: z
      .object({
        path: z.string().max(32768).nullable(),
        account: z.string().max(512),
        profile: z.enum(['enabled', 'disabled', 'unknown']),
        profileObserved: z.literal('unknown'),
      })
      .strict(),
    revision: z.number().int().positive(),
    notification: z.enum(['none', 'pending', 'delivered', 'suppressed']),
    deliveryRunId: id.nullable(),
    logsClearedAt: z.number().nonnegative().nullable().optional(),
    recovery: z
      .object({
        kind: z.literal('system-restart'),
        bootedAt: z.number().int().positive(),
        verifiedAt: z.number().int().positive(),
        executionResult: z.literal('unknown'),
      })
      .strict()
      .optional(),
  })
  .strict();
const terminal = (r: CommandRecord) =>
  ['exited', 'timed_out', 'stopped', 'failed'].includes(r.status) &&
  ['verified', 'not-required'].includes(r.cleanupState);
// 宽松空值检查下 zod 会把 .nullable() 字段推断成可选属性，与契约类型的必需字段冲突；
// 统一在此断言回契约类型，构建配置下类型一致，运行时行为不变。
const parseRecord = (payload: unknown): CommandRecord =>
  recordSchema.parse(payload) as CommandRecord;

export function bindCommandBatch(
  db: DatabaseSync,
  executionIds: string[],
  sessionId: string,
  runId: string,
): void {
  if (
    !executionIds.length ||
    executionIds.length > 32 ||
    new Set(executionIds).size !== executionIds.length
  )
    fail('invalid-notification', '任务通知批次无效');
  for (const executionId of executionIds) {
    const row = db
      .prepare('SELECT payload FROM command_executions WHERE execution_id=? AND session_id=?')
      .get(id.parse(executionId), sessionId);
    if (!row) fail('invalid-notification', '任务不属于当前会话');
    const record = parseRecord(JSON.parse(String(row['payload'])));
    if (record.deliveryRunId === runId) continue;
    if (record.notification !== 'pending' || record.deliveryRunId || !terminal(record))
      fail('notification-conflict', '任务通知已关联或未就绪');
    record.deliveryRunId = runId;
    record.notification = 'delivered';
    record.revision++;
    db.prepare(
      "UPDATE command_executions SET delivery_run_id=?,notification='delivered',revision=?,payload=? WHERE execution_id=?",
    ).run(runId, record.revision, JSON.stringify(record), executionId);
  }
}

export function createCommandRepositories(
  db: DatabaseSync,
  transact: <T>(action: () => T) => T,
): {
  [K in keyof CommandStore]: (
    ...args: Parameters<CommandStore[K]>
  ) => Awaited<ReturnType<CommandStore[K]>>;
} {
  const get = (key: string): CommandRecord | null => {
    const row = db
      .prepare('SELECT payload FROM command_executions WHERE execution_id=?')
      .get(id.parse(key));
    return row ? parseRecord(JSON.parse(String(row['payload']))) : null;
  };
  const write = (record: CommandRecord) => {
    db.prepare(
      'UPDATE command_executions SET job_id=?,status=?,cleanup_state=?,revision=?,finished_at=?,notification=?,delivery_run_id=?,logs_cleared_at=?,payload=? WHERE execution_id=?',
    ).run(
      record.jobId,
      record.status,
      record.cleanupState,
      record.revision,
      record.finishedAt,
      record.notification,
      record.deliveryRunId,
      record.logsClearedAt ?? null,
      JSON.stringify(record),
      record.executionId,
    );
    return record;
  };
  return {
    ...createCommandLifecycleRepositories(db, transact),
    prepareCommand(value) {
      return transact(() => {
        const record = parseRecord(value);
        const previous = get(record.executionId);
        if (previous) return previous;
        const tool = db
          .prepare(
            "SELECT t.name,t.status,r.session_id,r.permission_mode,p.permission_mode AS tool_permission_mode,p.shell_snapshot AS tool_shell_snapshot FROM tool_executions t JOIN runs r ON r.run_id=t.run_id LEFT JOIN tool_execution_policies p ON p.execution_id=t.execution_id WHERE t.execution_id=? AND r.run_id=? AND r.status='running'",
          )
          .get(record.executionId, record.originRunId);
        if (
          !tool ||
          tool['name'] !== 'shell' ||
          tool['status'] !== 'running' ||
          tool['session_id'] !== record.sessionId ||
          (tool['tool_permission_mode'] ?? tool['permission_mode']) !== record.permissionMode ||
          (tool['tool_permission_mode'] != null &&
            JSON.stringify(
              shellSnapshotSchema.parse(JSON.parse(String(tool['tool_shell_snapshot']))),
            ) !== JSON.stringify(record.shell)) ||
          record.status !== 'prepared' ||
          record.revision !== 1
        )
          fail('command-identity-conflict', '命令执行意图不属于当前运行');
        const occupied = db
          .prepare(
            "SELECT session_id,status,cleanup_state FROM command_executions WHERE status IN ('prepared','running','stopping','unknown') OR cleanup_state IN ('pending','failed','unknown')",
          )
          .all();
        if (
          occupied.some(
            (r) =>
              r['status'] === 'unknown' ||
              ['failed', 'unknown'].includes(String(r['cleanup_state'])),
          ) ||
          occupied.length >= COMMAND_GLOBAL_CAPACITY ||
          occupied.filter((r) => r['session_id'] === record.sessionId).length >=
            COMMAND_SESSION_CAPACITY
        )
          fail('EXECUTOR_BUSY', '命令容量已满或遗留进程清理未确认');
        db.prepare(
          'INSERT INTO command_executions(execution_id,session_id,origin_run_id,job_id,status,cleanup_state,revision,finished_at,notification,delivery_run_id,logs_cleared_at,payload) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
        ).run(
          record.executionId,
          record.sessionId,
          record.originRunId,
          record.jobId,
          record.status,
          record.cleanupState,
          1,
          record.finishedAt,
          record.notification,
          record.deliveryRunId,
          null,
          JSON.stringify(record),
        );
        return record;
      });
    },
    saveCommand({ record: value, expectedRevision }) {
      return transact(() => {
        const record = parseRecord(value);
        const previous = get(record.executionId);
        if (!previous) fail('command-missing', '命令记录不存在');
        if (previous.revision !== expectedRevision)
          fail('command-revision-conflict', '命令状态已变化');
        for (const key of [
          'sessionId',
          'originRunId',
          'workspaceId',
          'cwd',
          'permissionMode',
          'command',
          'shell',
          'policyVersion',
          'logVersion',
          'stdoutPath',
          'stderrPath',
          'jobId',
          'completionPolicy',
        ] as const)
          if (JSON.stringify(record[key]) !== JSON.stringify(previous[key]))
            fail('command-identity-conflict', '不能改变命令快照或执行归属');
        if (
          !(
            previous.pid === null &&
            record.pid !== null &&
            ['prepared', 'stopping', 'unknown'].includes(previous.status)
          ) &&
          (previous.startedAt !== record.startedAt || previous.deadlineAt !== record.deadlineAt)
        )
          fail('command-deadline-conflict', '不能重置已启动命令的时限');
        if (terminal(previous)) fail('command-finished', '不能覆盖已确认的命令终态');
        if (
          previous.terminationReason &&
          previous.terminationReason !== 'app_restarted_execution_unknown' &&
          record.terminationReason !== previous.terminationReason
        )
          fail('command-reason-conflict', '不能覆盖首次停止原因');
        if (
          record.stdoutSaved + record.stderrSaved > 64_000_000 ||
          record.stdoutSaved > record.stdoutBytes ||
          record.stderrSaved > record.stderrBytes
        )
          fail('command-log-limit', '日志字节计数无效');
        if (
          ['exited', 'timed_out', 'stopped', 'failed', 'unknown'].includes(record.status) &&
          (record.status !== previous.status || record.cleanupState !== previous.cleanupState)
        ) {
          record.resultVersion = `${record.executionId}:${expectedRevision + 1}`;
          record.noticeReadAt = null;
        }
        record.revision = expectedRevision + 1;
        return write(record);
      });
    },
    promoteCommand({ executionId, jobId, expectedRevision }) {
      return transact(() => {
        const previous = get(executionId);
        if (!previous) fail('command-missing', '命令记录不存在');
        if (previous.jobId) return previous;
        if (
          previous.revision !== expectedRevision ||
          previous.status !== 'running' ||
          previous.terminationReason ||
          (previous.deadlineAt !== null && Date.now() >= previous.deadlineAt)
        )
          fail('command-handoff-conflict', '命令已结束或不可移交');
        const run = db.prepare('SELECT status FROM runs WHERE run_id=?').get(previous.originRunId);
        if (
          run?.['status'] !== 'running' ||
          db
            .prepare(
              "SELECT 1 FROM tool_approvals a JOIN tool_executions t ON t.execution_id=a.execution_id WHERE t.run_id=? AND a.status='approved' AND a.automatic=0 AND a.kind IN ('file','directory','domain')",
            )
            .get(previous.originRunId)
        )
          fail('BACKGROUND_SCOPE_UNSUPPORTED', '当前运行的临时授权不能转入后台');
        return write({ ...previous, jobId: id.parse(jobId), revision: previous.revision + 1 });
      });
    },
    getCommand(input) {
      id.parse(input.sessionId);
      if (Boolean(input.jobId) === Boolean(input.executionId))
        fail('invalid-request', '只能指定一种执行标识');
      const row = db
        .prepare(
          'SELECT payload FROM command_executions WHERE session_id=? AND ' +
            (input.jobId ? 'job_id' : 'execution_id') +
            '=?',
        )
        .get(input.sessionId, id.parse(input.jobId ?? input.executionId));
      return row ? parseRecord(JSON.parse(String(row['payload']))) : null;
    },
    listCommands(input) {
      const where: string[] = [];
      const values: string[] = [];
      if (input.sessionId) {
        where.push('session_id=?');
        values.push(id.parse(input.sessionId));
      }
      if (input.originRunId) {
        where.push('origin_run_id=?');
        values.push(id.parse(input.originRunId));
      }
      if (input.active)
        where.push(
          "(status IN ('prepared','running','stopping','unknown') OR cleanup_state IN ('pending','failed','unknown'))",
        );
      if (input.pendingNotifications)
        where.push("notification='pending' AND delivery_run_id IS NULL");
      return db
        .prepare(
          'SELECT payload FROM command_executions' +
            (where.length ? ' WHERE ' + where.join(' AND ') : '') +
            (input.pendingNotifications
              ? ' ORDER BY rowid LIMIT 1000'
              : ' ORDER BY rowid DESC LIMIT 1000'),
        )
        .all(...values)
        .map((row) => parseRecord(JSON.parse(String(row['payload']))));
    },
    getCommandPreference() {
      return String(
        db.prepare("SELECT value FROM command_preferences WHERE key='shell'").get()?.['value'] ??
          'auto',
      );
    },
    getCommandPreferenceDialect() {
      const row = db
        .prepare("SELECT value FROM command_preferences WHERE key='shell-dialect'")
        .get();
      const parsed = shellDialectSchema.safeParse(row?.['value']);
      return parsed.success ? parsed.data : null;
    },
    saveCommandPreference(selected, dialect) {
      z.string().min(1).max(192).parse(selected);
      const parsed = dialect === undefined ? undefined : shellDialectSchema.parse(dialect);
      transact(() => {
        db.prepare("UPDATE command_preferences SET value=? WHERE key='shell'").run(selected);
        if (selected === 'auto' || !parsed)
          db.prepare("DELETE FROM command_preferences WHERE key='shell-dialect'").run();
        else
          db.prepare(
            "INSERT INTO command_preferences(key,value) VALUES('shell-dialect',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
          ).run(parsed);
      });
    },
    getShellCatalog() {
      const row = db
        .prepare("SELECT value FROM command_preferences WHERE key='shell-catalog-v1'")
        .get();
      if (!row) return null;
      try {
        return shellCatalogSchema.parse(JSON.parse(String(row['value'])));
      } catch {
        return null;
      }
    },
    getDefaultPermission() {
      const row = db
        .prepare("SELECT value FROM command_preferences WHERE key='default-permission'")
        .get();
      return permissionModeSchema.parse(row?.['value'] ?? 'auto');
    },
    saveDefaultPermission(mode) {
      const value = permissionModeSchema.parse(mode);
      transact(() => {
        db.prepare(
          "INSERT INTO command_preferences(key,value) VALUES('default-permission',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        ).run(value);
      });
    },
    saveShellCatalog(catalog) {
      const value = shellCatalogSchema.parse(catalog);
      transact(() => {
        db.prepare(
          "INSERT INTO command_preferences(key,value) VALUES('shell-catalog-v1',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        ).run(JSON.stringify(value));
      });
    },
    listRunFileGrants(runId) {
      return db
        .prepare(
          "SELECT DISTINCT a.path FROM tool_approvals a JOIN tool_executions t ON t.execution_id=a.execution_id WHERE t.run_id=? AND a.kind='file' AND a.status='approved' AND a.automatic=0",
        )
        .all(id.parse(runId))
        .map((row) => String(row['path']));
    },
    listRunScopes(runId) {
      return db
        .prepare(
          "SELECT DISTINCT a.path,a.kind,a.access_mode AS accessMode FROM tool_approvals a JOIN tool_executions t ON t.execution_id=a.execution_id WHERE t.run_id=? AND a.kind IN ('file','directory','domain','browser') AND a.status='approved' AND a.automatic=0",
        )
        .all(id.parse(runId)) as {
        path: string;
        kind: 'file' | 'directory' | 'domain' | 'browser';
        accessMode: 'read' | 'write';
      }[];
    },
    recoverCommands() {
      return transact(() =>
        db
          .prepare(
            "SELECT payload FROM command_executions WHERE status IN ('prepared','running','stopping','unknown') OR cleanup_state IN ('pending','failed','unknown')",
          )
          .all()
          .map((row) => {
            const r = parseRecord(JSON.parse(String(row['payload'])));
            return write({
              ...r,
              status: 'unknown',
              ...(r.status !== 'unknown' || r.cleanupState !== 'unknown'
                ? { resultVersion: `${r.executionId}:${r.revision + 1}`, noticeReadAt: null }
                : {}),
              cleanupState: 'unknown',
              terminationReason: r.terminationReason ?? 'app_restarted_execution_unknown',
              revision: r.revision + 1,
            });
          }),
      );
    },
    suppressCommandNotifications(originRunId) {
      transact(() => {
        for (const row of db
          .prepare(
            "SELECT payload FROM command_executions WHERE origin_run_id=? AND notification<>'delivered'",
          )
          .all(id.parse(originRunId))) {
          const r = parseRecord(JSON.parse(String(row['payload'])));
          write({ ...r, notification: 'suppressed', revision: r.revision + 1 });
        }
      });
    },
    bindCommandNotification({ executionIds, runId }) {
      transact(() => {
        const row = db.prepare('SELECT session_id FROM runs WHERE run_id=?').get(id.parse(runId));
        if (!row) fail('run-missing', '通知运行不存在');
        bindCommandBatch(db, executionIds, String(row['session_id']), runId);
      });
    },
    listCommandLogsForCleanup(before) {
      return db
        .prepare(
          "SELECT payload FROM command_executions WHERE finished_at<? AND status IN ('exited','timed_out','stopped','failed') AND cleanup_state IN ('verified','not-required') AND notification NOT IN ('pending') AND logs_cleared_at IS NULL ORDER BY finished_at LIMIT 100",
        )
        .all(z.number().finite().parse(before))
        .map((row) => parseRecord(JSON.parse(String(row['payload']))));
    },
    clearCommandLogs(executionId) {
      transact(() => {
        const r = get(executionId);
        if (!r || !terminal(r) || r.notification === 'pending')
          fail('command-active', '不能清理活动或待核对日志');
        write({ ...r, logsClearedAt: Date.now(), revision: r.revision + 1 });
      });
    },
  };
}
