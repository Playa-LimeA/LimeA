import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type {
  AutomationInsert,
  AutomationStore,
  AutomationUpdate,
  DueAutomationClaim,
} from '../../application/ports/automation-store.ts';
import {
  automationScheduleRuleSchema,
  type Automation,
  type AutomationRun,
  type AutomationRunOutcome,
  type AutomationRunPage,
  type AutomationScheduleRule,
} from '../../shared/contracts/automations.ts';
import { isOneShotAutomation } from '../../shared/automations/automation-schedule.ts';
import { computeFollowupAutomationNextRunAt } from '../../shared/automations/automation-cron.ts';
import { fail } from './errors.ts';

/**
 * 定时任务定义与触发台账的读写。
 *
 * 端口声明的是 Promise；这里是数据库线程里的同步实现，由客户端负责包装。
 * claimDueAutomations / recoverAutomations 的事务语义是这个模块的核心：
 * 认领、错过跳过与重启核对都必须在单事务内完成，台账 runId 保证同一触发槽不重复派发。
 */
type SyncAutomationStore = {
  [Key in keyof AutomationStore]: (
    ...args: Parameters<AutomationStore[Key]>
  ) => Awaited<ReturnType<AutomationStore[Key]>>;
};

const AUTOMATION_COLUMNS = `automation_id AS automationId, title, prompt, cron_expr AS cronExpr, schedule_rule AS scheduleRuleJson,
  workspace_id AS workspaceId, permission_mode AS permissionMode, origin, recurring, max_runs AS maxRuns, end_at AS endAt,
  run_count AS runCount, lifecycle_status AS lifecycleStatus, next_run_at AS nextRunAt, last_run_at AS lastRunAt,
  dispatch_status AS dispatchStatus, dispatch_attempts AS dispatchAttempts, retry_at AS retryAt, last_error AS lastError,
  created_at AS createdAt, updated_at AS updatedAt`;

const RUN_COLUMNS = `run_id AS runId, automation_id AS automationId, trigger_kind AS trigger, scheduled_at AS scheduledAt,
  dispatch_status AS dispatchStatus, outcome, session_id AS sessionId, error, attempts, created_at AS createdAt,
  updated_at AS updatedAt`;

interface AutomationRow extends Omit<Automation, 'scheduleRule'> {
  scheduleRuleJson: string | null;
}

function decodeScheduleRule(row: AutomationRow): Automation {
  const { scheduleRuleJson, ...rest } = row;
  return {
    ...rest,
    recurring: Boolean(row.recurring),
    maxRuns: row.maxRuns ?? undefined,
    endAt: row.endAt ?? undefined,
    nextRunAt: row.nextRunAt ?? undefined,
    lastRunAt: row.lastRunAt ?? undefined,
    retryAt: row.retryAt ?? undefined,
    lastError: row.lastError ?? undefined,
    scheduleRule:
      scheduleRuleJson == null
        ? undefined
        : (automationScheduleRuleSchema.parse(
            JSON.parse(scheduleRuleJson),
          ) as AutomationScheduleRule),
  };
}

/** SQLite 的 NULL 统一归一为契约里的 undefined 可选字段。 */
function decodeRun(row: AutomationRun): AutomationRun {
  return {
    ...row,
    scheduledAt: row.scheduledAt ?? undefined,
    outcome: row.outcome ?? undefined,
    sessionId: row.sessionId ?? undefined,
    error: row.error ?? undefined,
  };
}

function followupNextRunAt(automation: Automation, now: number): number | null {
  return computeFollowupAutomationNextRunAt(
    {
      cronExpr: automation.cronExpr,
      recurring: automation.recurring,
      maxRuns: automation.maxRuns,
      scheduleRule: automation.scheduleRule,
    },
    now,
  );
}

export function createAutomationRepositories(
  db: DatabaseSync,
  transact: <T>(action: () => T) => T,
): SyncAutomationStore {
  const getAutomationRow = (automationId: string): AutomationRow | null =>
    (db
      .prepare(`SELECT ${AUTOMATION_COLUMNS} FROM automations WHERE automation_id = ?`)
      .get(automationId) as unknown as AutomationRow | undefined) ?? null;
  const getAutomation = (automationId: string): Automation | null => {
    const row = getAutomationRow(automationId);
    return row ? decodeScheduleRule(row) : null;
  };
  const getRun = (runId: string): AutomationRun | null => {
    const row = db
      .prepare(`SELECT ${RUN_COLUMNS} FROM automation_runs WHERE run_id = ?`)
      .get(runId) as unknown as AutomationRun | undefined;
    return row ? decodeRun(row) : null;
  };

  const insertRunRow = (input: {
    runId: string;
    automationId: string;
    trigger: 'schedule' | 'manual';
    scheduledAt: number | null;
    now: number;
  }): boolean =>
    db
      .prepare(
        `INSERT INTO automation_runs (run_id, automation_id, trigger_kind, scheduled_at, dispatch_status, attempts, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'claimed', 0, ?, ?) ON CONFLICT(run_id) DO NOTHING`,
      )
      .run(input.runId, input.automationId, input.trigger, input.scheduledAt, input.now, input.now)
      .changes > 0;

  return {
    listAutomations() {
      return (
        db
          .prepare(
            `SELECT ${AUTOMATION_COLUMNS} FROM automations ORDER BY created_at DESC, automation_id DESC`,
          )
          .all() as unknown as AutomationRow[]
      ).map(decodeScheduleRule);
    },
    getAutomation(automationId: string) {
      if (typeof automationId !== 'string' || automationId.length === 0)
        fail('automation-input', '任务标识不能为空');
      return getAutomation(automationId);
    },
    insertAutomation(input: AutomationInsert) {
      return transact(() => {
        const ruleJson = input.scheduleRule ? JSON.stringify(input.scheduleRule) : null;
        try {
          db.prepare(
            `INSERT INTO automations (automation_id, title, prompt, cron_expr, schedule_rule, workspace_id, permission_mode, origin,
               recurring, max_runs, end_at, run_count, lifecycle_status, next_run_at, dispatch_status, dispatch_attempts, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'active', ?, 'idle', 0, ?, ?)`,
          ).run(
            input.automationId,
            input.title,
            input.prompt,
            input.cronExpr,
            ruleJson,
            input.workspaceId,
            input.permissionMode,
            input.origin,
            input.recurring ? 1 : 0,
            input.maxRuns ?? null,
            input.endAt ?? null,
            input.nextRunAt,
            input.now,
            input.now,
          );
        } catch (error) {
          if (String(error).includes('UNIQUE constraint failed'))
            fail('automation-conflict', '任务标识已存在');
          throw error;
        }
        return getAutomation(input.automationId)!;
      });
    },
    updateAutomation(input: AutomationUpdate) {
      return transact(() => {
        const previous = getAutomation(input.automationId);
        if (!previous) fail('automation-missing', '任务不存在');
        const assignments: string[] = ['updated_at = ?'];
        const values: SQLInputValue[] = [input.now];
        const set = (column: string, value: SQLInputValue): void => {
          assignments.push(`${column} = ?`);
          values.push(value);
        };
        if (input.title !== undefined) set('title', input.title);
        if (input.prompt !== undefined) set('prompt', input.prompt);
        if (input.cronExpr !== undefined) set('cron_expr', input.cronExpr);
        if (input.scheduleRule !== undefined)
          set('schedule_rule', input.scheduleRule ? JSON.stringify(input.scheduleRule) : null);
        if (input.workspaceId !== undefined) set('workspace_id', input.workspaceId);
        if (input.permissionMode !== undefined) set('permission_mode', input.permissionMode);
        if (input.recurring !== undefined) set('recurring', input.recurring ? 1 : 0);
        if (input.maxRuns !== undefined) set('max_runs', input.maxRuns);
        if (input.endAt !== undefined) set('end_at', input.endAt);
        if (input.lifecycleStatus !== undefined) set('lifecycle_status', input.lifecycleStatus);
        if (input.nextRunAt !== undefined) set('next_run_at', input.nextRunAt);
        if (input.resetDispatch) {
          assignments.push("dispatch_status = 'idle'", 'dispatch_attempts = 0', 'retry_at = NULL');
        }
        db.prepare(`UPDATE automations SET ${assignments.join(', ')} WHERE automation_id = ?`).run(
          ...values,
          input.automationId,
        );
        return getAutomation(input.automationId)!;
      });
    },
    restartAutomation(input) {
      return transact(() => {
        const previous = getAutomation(input.automationId);
        if (!previous) fail('automation-missing', '任务不存在');
        if (previous.lifecycleStatus !== 'failed')
          fail('automation-restart', '只有失败的任务可以重新排队');
        db.prepare(
          `UPDATE automations SET lifecycle_status='active', dispatch_status='idle', dispatch_attempts=0,
             retry_at=NULL, last_error=NULL, next_run_at=?, updated_at=? WHERE automation_id=?`,
        ).run(input.nextRunAt, input.now, input.automationId);
        return getAutomation(input.automationId)!;
      });
    },
    deleteAutomation(automationId: string) {
      return transact(() => {
        const changes = db
          .prepare('DELETE FROM automations WHERE automation_id = ?')
          .run(automationId).changes;
        if (changes === 0) fail('automation-missing', '任务不存在');
      });
    },
    claimDueAutomations(input) {
      const { now, misfireGraceMs } = input;
      return transact(() => {
        const claims: DueAutomationClaim[] = [];

        // 1. 退避到期的失败派发重新认领同一条台账行（不产生新触发槽）。
        const retries = db
          .prepare(
            `SELECT ${AUTOMATION_COLUMNS} FROM automations
             WHERE lifecycle_status='active' AND dispatch_status='failed_to_dispatch'
               AND retry_at IS NOT NULL AND retry_at <= ?`,
          )
          .all(now) as unknown as AutomationRow[];
        for (const row of retries) {
          const automation = decodeScheduleRule(row);
          const openRun = db
            .prepare(
              `SELECT ${RUN_COLUMNS} FROM automation_runs
               WHERE automation_id = ? AND dispatch_status IN ('claimed','failed_to_dispatch') AND outcome IS NULL
               ORDER BY created_at DESC, run_id DESC LIMIT 1`,
            )
            .get(automation.automationId) as unknown as AutomationRun | undefined;
          if (!openRun) {
            // 台账行缺失属于数据不一致：复位派发位，让到期分支按 next_run_at 自愈。
            db.prepare(
              `UPDATE automations SET dispatch_status='idle', retry_at=NULL, updated_at=? WHERE automation_id=?`,
            ).run(now, automation.automationId);
            continue;
          }
          db.prepare(
            `UPDATE automation_runs SET dispatch_status='claimed', updated_at=? WHERE run_id=?`,
          ).run(now, openRun.runId);
          db.prepare(
            `UPDATE automations SET dispatch_status='claimed', retry_at=NULL, updated_at=? WHERE automation_id=?`,
          ).run(now, automation.automationId);
          claims.push({
            run: getRun(openRun.runId)!,
            automation: getAutomation(automation.automationId)!,
          });
        }

        // 2. 到期任务：先判终态与错过窗口，再建台账认领。
        const due = db
          .prepare(
            `SELECT ${AUTOMATION_COLUMNS} FROM automations
             WHERE lifecycle_status='active' AND dispatch_status='idle'
               AND next_run_at IS NOT NULL AND next_run_at <= ?`,
          )
          .all(now) as unknown as AutomationRow[];
        for (const row of due) {
          const automation = decodeScheduleRule(row);
          const scheduledAt = automation.nextRunAt!;

          // 有限次已跑满或下次槽位已过截止时间：不派发，直接收尾。
          const exhausted = automation.maxRuns != null && automation.runCount >= automation.maxRuns;
          const pastEnd = automation.endAt != null && scheduledAt > automation.endAt;
          if (exhausted || pastEnd) {
            db.prepare(
              `UPDATE automations SET next_run_at=NULL, lifecycle_status='completed', updated_at=? WHERE automation_id=?`,
            ).run(now, automation.automationId);
            continue;
          }

          // 一次性任务：认领本槽后调度终结；生命周期在派发成功后收尾为 completed，
          // 派发失败仍走退避，不能在认领时提前终结。
          if (isOneShotAutomation(automation)) {
            const created = insertRunRow({
              runId: `${automation.automationId}:${scheduledAt}`,
              automationId: automation.automationId,
              trigger: 'schedule',
              scheduledAt,
              now,
            });
            db.prepare(
              `UPDATE automations SET dispatch_status='claimed', next_run_at=NULL, updated_at=? WHERE automation_id=?`,
            ).run(now, automation.automationId);
            if (created)
              claims.push({
                run: getRun(`${automation.automationId}:${scheduledAt}`)!,
                automation: getAutomation(automation.automationId)!,
              });
            continue;
          }

          // 错过窗口：记 skipped 台账并推进，不补跑。
          if (scheduledAt < now - misfireGraceMs) {
            db.prepare(
              `INSERT INTO automation_runs (run_id, automation_id, trigger_kind, scheduled_at, dispatch_status, attempts, created_at, updated_at)
               VALUES (?, ?, 'schedule', ?, 'skipped', 0, ?, ?) ON CONFLICT(run_id) DO NOTHING`,
            ).run(
              `${automation.automationId}:${scheduledAt}`,
              automation.automationId,
              scheduledAt,
              now,
              now,
            );
            db.prepare(
              `UPDATE automations SET next_run_at=?, updated_at=? WHERE automation_id=?`,
            ).run(followupNextRunAt(automation, now), now, automation.automationId);
            continue;
          }

          const created = insertRunRow({
            runId: `${automation.automationId}:${scheduledAt}`,
            automationId: automation.automationId,
            trigger: 'schedule',
            scheduledAt,
            now,
          });
          db.prepare(
            `UPDATE automations SET dispatch_status='claimed', next_run_at=?, updated_at=? WHERE automation_id=?`,
          ).run(followupNextRunAt(automation, now), now, automation.automationId);
          if (created)
            claims.push({
              run: getRun(`${automation.automationId}:${scheduledAt}`)!,
              automation: getAutomation(automation.automationId)!,
            });
        }
        return claims;
      });
    },
    insertManualRun(input) {
      return transact(() => {
        const automation = getAutomation(input.automationId);
        if (!automation) fail('automation-missing', '任务不存在');
        if (automation.dispatchStatus !== 'idle') return null;
        if (
          !insertRunRow({
            runId: input.runId,
            automationId: input.automationId,
            trigger: 'manual',
            scheduledAt: null,
            now: input.now,
          })
        )
          return null;
        db.prepare(
          `UPDATE automations SET dispatch_status='claimed', updated_at=? WHERE automation_id=?`,
        ).run(input.now, input.automationId);
        return getRun(input.runId)!;
      });
    },
    markAutomationDispatched(input) {
      return transact(() => {
        const run = getRun(input.runId);
        if (!run) fail('automation-run-missing', '台账行不存在');
        db.prepare(
          `UPDATE automation_runs SET dispatch_status='dispatched', outcome='running', session_id=?, updated_at=? WHERE run_id=?`,
        ).run(input.sessionId, input.now, input.runId);
        db.prepare(
          `UPDATE automations SET dispatch_status='dispatched', last_run_at=?, run_count=run_count+1,
             dispatch_attempts=0, retry_at=NULL, last_error=NULL, updated_at=?,
             lifecycle_status=CASE
               WHEN next_run_at IS NULL AND recurring=0 THEN 'completed'
               WHEN max_runs IS NOT NULL AND run_count + 1 >= max_runs THEN 'completed'
               ELSE lifecycle_status END
           WHERE automation_id=?`,
        ).run(input.now, input.now, run.automationId);
      });
    },
    markAutomationDispatchFailed(input) {
      return transact(() => {
        const run = getRun(input.runId);
        if (!run) fail('automation-run-missing', '台账行不存在');
        db.prepare(
          `UPDATE automation_runs SET dispatch_status='failed_to_dispatch', error=?, updated_at=? WHERE run_id=?`,
        ).run(input.error.slice(0, 2048), input.now, input.runId);
        if (input.retryAt == null) {
          db.prepare(
            `UPDATE automations SET dispatch_status='failed_to_dispatch', dispatch_attempts=dispatch_attempts+1,
               retry_at=NULL, last_error=?, lifecycle_status='failed', next_run_at=NULL, updated_at=? WHERE automation_id=?`,
          ).run(input.error.slice(0, 2048), input.now, run.automationId);
        } else {
          db.prepare(
            `UPDATE automations SET dispatch_status='failed_to_dispatch', dispatch_attempts=dispatch_attempts+1,
               retry_at=?, last_error=?, updated_at=? WHERE automation_id=?`,
          ).run(input.retryAt, input.error.slice(0, 2048), input.now, run.automationId);
        }
      });
    },
    recoverAutomations(input) {
      const { now } = input;
      return transact(() => {
        // 认领后未派发：结果未知，不自动重放；下次到期由错过窗口策略处理。
        db.prepare(
          `UPDATE automation_runs SET dispatch_status='failed_to_dispatch', error='应用重启，派发结果未知', updated_at=?
           WHERE dispatch_status='claimed'`,
        ).run(now);
        // 已派发但运行被中断：会话运行本身由 interruptRuns 收口，这里补台账终态。
        db.prepare(
          `UPDATE automation_runs SET outcome='stopped', error='应用重启，运行已中断', updated_at=?
           WHERE dispatch_status='dispatched' AND outcome='running'`,
        ).run(now);
        db.prepare(
          `UPDATE automations SET dispatch_status='idle', retry_at=NULL,
             last_error=coalesce(last_error, '应用重启，上次派发结果未知'), updated_at=?
           WHERE dispatch_status IN ('claimed','dispatched','failed_to_dispatch')`,
        ).run(now);
        // 一次性任务的槽位在重启核对中已被消耗（派发结果未知），不再有下次运行：收尾。
        db.prepare(
          `UPDATE automations SET lifecycle_status='completed', updated_at=?
           WHERE lifecycle_status='active' AND recurring=0 AND next_run_at IS NULL AND dispatch_status='idle'`,
        ).run(now);
      });
    },
    settleAutomationRun(input) {
      return transact(() => {
        const run = db
          .prepare(
            `SELECT ${RUN_COLUMNS} FROM automation_runs WHERE session_id=? AND outcome='running'
             ORDER BY created_at DESC, run_id DESC LIMIT 1`,
          )
          .get(input.sessionId) as unknown as AutomationRun | undefined;
        if (!run) return false;
        db.prepare(
          `UPDATE automation_runs SET outcome=?, error=?, updated_at=? WHERE run_id=?`,
        ).run(
          input.outcome satisfies Exclude<AutomationRunOutcome, 'running'>,
          input.error?.slice(0, 2048) ?? null,
          input.now,
          run.runId,
        );
        db.prepare(
          `UPDATE automations SET dispatch_status='idle', updated_at=? WHERE automation_id=? AND dispatch_status='dispatched'`,
        ).run(input.now, run.automationId);
        return true;
      });
    },
    listAutomationRuns(input) {
      const cursor = input.before ?? null;
      const rows = db
        .prepare(
          `SELECT ${RUN_COLUMNS} FROM automation_runs WHERE automation_id = ?
           ${cursor ? 'AND (created_at, run_id) < (?, ?)' : ''}
           ORDER BY created_at DESC, run_id DESC LIMIT ?`,
        )
        .all(
          input.automationId,
          ...(cursor ? [cursor.createdAt, cursor.runId] : []),
          input.limit + 1,
        ) as unknown as AutomationRun[];
      const more = rows.length > input.limit;
      const items = rows.slice(0, input.limit).map(decodeRun);
      const last = items.at(-1);
      const page: AutomationRunPage = {
        items,
        nextCursor: more && last ? { createdAt: last.createdAt, runId: last.runId } : null,
      };
      return page;
    },
    deleteAutomationRun(runId: string) {
      return transact(() => {
        const changes = db
          .prepare('DELETE FROM automation_runs WHERE run_id = ?')
          .run(runId).changes;
        if (changes === 0) fail('automation-run-missing', '台账行不存在');
      });
    },
    pruneAutomationRuns(input) {
      return transact(() => {
        db.prepare(
          `DELETE FROM automation_runs WHERE run_id IN (
             SELECT run_id FROM (
               SELECT run_id, ROW_NUMBER() OVER (PARTITION BY automation_id ORDER BY created_at DESC, run_id DESC) AS position
               FROM automation_runs
             ) WHERE position > ?
           )`,
        ).run(input.keepPerAutomation);
      });
    },
  };
}
