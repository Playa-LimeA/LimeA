import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type {
  AutomationInsert,
  AutomationStore,
  AutomationUpdate,
  DueAutomationClaim,
} from '../../application/ports/automation-store.ts';
import {
  AUTOMATION_CREATE_LIMIT,
  AUTOMATION_NO_MODEL_ERROR,
  AUTOMATION_RETRY_BACKOFF_MS,
  DEFAULT_MORNING_BRIEF_PRESET_CONFIG,
  automationScheduleRuleSchema,
  morningBriefPresetConfigSchema,
  type Automation,
  type AutomationPresetKind,
  type AutomationRun,
  type AutomationRunOutcome,
  type AutomationRunPage,
  type AutomationScheduleRule,
} from '../../shared/contracts/automations.ts';
import {
  getMorningBriefSnapshot,
  hasMorningBriefPresetColumns,
  hasUnreadMorningBrief,
} from './morning-brief.ts';
import { sessionIdForRequest } from '../../application/conversations/request-session-id.ts';
import {
  AUTOMATION_MISFIRE_GRACE_MS,
  computeFollowupAutomationNextRunAt,
} from '../../shared/automations/automation-cron.ts';
import {
  teamAutomationActor,
  availableScheduleOwner,
  queueTeamSchedule,
  suspendUnavailableSchedules,
} from './team-automations.ts';
import { afterInputRemoval } from './session-inputs.ts';
import {
  assertGroupScheduleAvailable,
  groupScheduleActor,
  hasGroupSchedules,
  prepareGroupSchedule,
  saveGroupScheduleReceipt,
  settleGroupSchedule,
} from './group-schedule-delivery.ts';
import { fail } from './errors.ts';
import { currentProjectBinding } from './workspaces.ts';
import { projectBindingSchema } from '../../shared/contracts/workspaces.ts';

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

const AUTOMATION_COLUMNS = `automation_id AS automationId, owner_character_id AS ownerCharacterId,
  (SELECT json_extract(r.summary,'$.name') FROM character_library c JOIN character_revisions r ON r.character_id=c.character_id AND r.revision=c.latest_revision WHERE c.character_id=automations.owner_character_id) AS ownerName,
  title, prompt, cron_expr AS cronExpr, schedule_rule AS scheduleRuleJson,
  workspace_id AS workspaceId, permission_mode AS permissionMode, origin, recurring, max_runs AS maxRuns, end_at AS endAt,
  run_count AS runCount, lifecycle_status AS lifecycleStatus, next_run_at AS nextRunAt, last_run_at AS lastRunAt,
  dispatch_status AS dispatchStatus, dispatch_attempts AS dispatchAttempts, retry_at AS retryAt, last_error AS lastError,
  created_at AS createdAt, updated_at AS updatedAt`;

const RUN_COLUMNS = `run_id AS runId, automation_id AS automationId, trigger_kind AS trigger, scheduled_at AS scheduledAt,
  dispatch_status AS dispatchStatus, outcome, session_id AS sessionId, error, attempts, created_at AS createdAt,
  updated_at AS updatedAt`;

const ACTIVE_RUN = "(dispatch_status='claimed' OR outcome='running')";
const NO_ACTIVE_RUN = `NOT EXISTS (
  SELECT 1 FROM automation_runs WHERE automation_runs.automation_id=automations.automation_id AND ${ACTIVE_RUN}
)`;

interface PersistedDispatch {
  sessionId: string;
  outcome: AutomationRunOutcome;
  startedAt: number;
  error: string | null;
}

interface AutomationRow extends Omit<
  Automation,
  'scheduleRule' | 'projectBinding' | 'presetKind' | 'presetConfig'
> {
  groupAudienceJson?: string | null;
  presetKind?: AutomationPresetKind | null;
  presetConfigJson?: string | null;
  scheduleRuleJson: string | null;
  projectBindingJson?: string | null;
}

function decodeScheduleRule(row: AutomationRow): Automation {
  const {
    scheduleRuleJson,
    projectBindingJson,
    groupAudienceJson,
    groupRoomId,
    presetKind,
    presetConfigJson,
    ...rest
  } = row;
  return {
    ...rest,
    ...(groupRoomId && groupAudienceJson
      ? { groupRoomId, groupAudience: JSON.parse(groupAudienceJson) }
      : {}),
    ...(presetKind ? { presetKind } : {}),
    ...(presetConfigJson
      ? { presetConfig: morningBriefPresetConfigSchema.parse(JSON.parse(presetConfigJson)) }
      : {}),
    ...(projectBindingJson
      ? { projectBinding: projectBindingSchema.parse(JSON.parse(projectBindingJson)) }
      : {}),
    ownerCharacterId: row.ownerCharacterId ?? undefined,
    ownerName: row.ownerName ?? undefined,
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
  const { groupMessageId, ...fields } = row;
  return {
    ...fields,
    ...(groupMessageId ? { groupMessageId } : {}),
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
  const projectBindings = db
    .prepare('PRAGMA table_info(automations)')
    .all()
    .some((column) => column['name'] === 'project_binding');
  const groupsEnabled = hasGroupSchedules(db);
  const presetsEnabled = hasMorningBriefPresetColumns(db);
  const columns =
    AUTOMATION_COLUMNS +
    (projectBindings ? ', project_binding AS projectBindingJson' : '') +
    (groupsEnabled ? ', group_room_id AS groupRoomId, group_audience AS groupAudienceJson' : '') +
    (presetsEnabled ? ', preset_kind AS presetKind, preset_config AS presetConfigJson' : '');
  const runColumns =
    RUN_COLUMNS +
    (groupsEnabled
      ? ', (SELECT message_id FROM team_group_schedule_messages s WHERE s.run_id=automation_runs.run_id) AS groupMessageId'
      : '');
  const getAutomationRow = (automationId: string): AutomationRow | null =>
    (db
      .prepare(`SELECT ${columns} FROM automations WHERE automation_id = ?`)
      .get(automationId) as unknown as AutomationRow | undefined) ?? null;
  const getAutomation = (automationId: string): Automation | null => {
    const row = getAutomationRow(automationId);
    return row ? decodeScheduleRule(row) : null;
  };
  const getRun = (runId: string): AutomationRun | null => {
    const row = db
      .prepare(`SELECT ${runColumns} FROM automation_runs WHERE run_id = ?`)
      .get(runId) as unknown as AutomationRun | undefined;
    return row ? decodeRun(row) : null;
  };

  // 旧版未记录失败次数。它先计算 retry_at，随后读取时钟写台账，两次取时可能相差数毫秒。
  // 删除旧版待重试行后，不能把同名错误的更早历史行当成当前槽位。
  const pendingRetryId = (automationId: string): string | null => {
    const plan = getAutomation(automationId);
    if (plan?.dispatchStatus !== 'failed_to_dispatch' || plan.retryAt == null) return null;
    const delay = AUTOMATION_RETRY_BACKOFF_MS[plan.dispatchAttempts - 1];
    if (delay === undefined) return null;
    const failureAt = plan.retryAt - delay;
    const consumedOneShot =
      !plan.recurring &&
      plan.maxRuns === 1 &&
      plan.runCount === 0 &&
      plan.nextRunAt == null &&
      (plan.lifecycleStatus === 'active' || plan.lifecycleStatus === 'paused');
    const rows = db
      .prepare(
        `SELECT run_id AS id, attempts FROM automation_runs
      WHERE automation_id=? AND dispatch_status='failed_to_dispatch' AND outcome IS NULL AND error=?
        AND (attempts=? OR (attempts=0 AND updated_at BETWEEN ? AND ? AND (NOT ? OR trigger_kind='schedule')))
      ORDER BY rowid DESC LIMIT 2`,
      )
      .all(
        automationId,
        plan.lastError ?? null,
        plan.dispatchAttempts,
        failureAt,
        Math.min(plan.updatedAt, plan.retryAt - 1),
        Number(consumedOneShot),
      ) as { id: string; attempts: number }[];
    // 新版只允许删除非活跃行，最后插入的确认失败行就是当前槽。旧版需要唯一时间证据。
    return rows.length === 1 || (rows[0]?.attempts ?? 0) > 0 ? rows[0]!.id : null;
  };

  const persistedDispatch = (run: AutomationRun): PersistedDispatch | undefined => {
    const requestKey = `automation-${run.runId}`;
    return db
      .prepare(
        `SELECT session_id AS sessionId, started_at AS startedAt, error_code AS error,
      CASE status WHEN 'completed' THEN 'succeeded' WHEN 'running' THEN 'running'
        WHEN 'failed' THEN 'failed' ELSE 'stopped' END AS outcome
      FROM runs WHERE session_id=? AND request_key=?`,
      )
      .get(run.sessionId ?? sessionIdForRequest(requestKey), requestKey) as unknown as
      PersistedDispatch | undefined;
  };

  // 一个旧版本计划可能留下多条同时在途的台账。释放某一条不能开放另一条占用的计划。
  const refreshOccupancy = (automationId: string, now: number) => {
    if (pendingRetryId(automationId)) return;
    const active = db
      .prepare(
        `SELECT dispatch_status AS status FROM automation_runs
      WHERE automation_id=? AND ${ACTIVE_RUN} ORDER BY rowid DESC LIMIT 1`,
      )
      .get(automationId);
    const status = active?.status ?? 'idle';
    db.prepare(
      `UPDATE automations SET dispatch_status=?, retry_at=NULL, updated_at=?
      WHERE automation_id=? AND lifecycle_status<>'failed' AND (dispatch_status<>? OR retry_at IS NOT NULL)`,
    ).run(status, now, automationId, status);
  };

  const recordDispatch = (
    run: AutomationRun,
    sessionId: string,
    now: number,
    durable?: PersistedDispatch,
  ) => {
    const pending = pendingRetryId(run.automationId);
    db.prepare(
      `UPDATE automation_runs SET dispatch_status='dispatched', outcome=?, session_id=?, error=?, updated_at=?
      WHERE run_id=?`,
    ).run(durable?.outcome ?? 'running', sessionId, durable?.error ?? null, now, run.runId);
    // 旧版可能在回执事务提交后又记为派发失败。session_id 与计数在同一事务写入。
    if (run.sessionId == null) {
      db.prepare(
        `UPDATE automations SET last_run_at=max(coalesce(last_run_at,0),?), run_count=run_count+1,
        lifecycle_status=CASE WHEN lifecycle_status='failed' THEN lifecycle_status
          WHEN next_run_at IS NULL AND recurring=0 THEN 'completed'
          WHEN max_runs IS NOT NULL AND run_count+1 >= max_runs THEN 'completed' ELSE lifecycle_status END,
        updated_at=? WHERE automation_id=?`,
      ).run(durable?.startedAt ?? now, now, run.automationId);
    }
    if (pending === run.runId || pending == null) {
      db.prepare(
        `UPDATE automations SET dispatch_attempts=0, retry_at=NULL, last_error=NULL
        WHERE automation_id=? AND lifecycle_status<>'failed'`,
      ).run(run.automationId);
    }
    refreshOccupancy(run.automationId, now);
  };

  const restorePlanAfterDispatch = (automationId: string, now: number) => {
    const plan = getAutomation(automationId)!;
    const exhausted = plan.maxRuns != null && plan.runCount >= plan.maxRuns;
    const next = exhausted ? null : followupNextRunAt(plan, now);
    const complete = next == null || (plan.endAt != null && next > plan.endAt);
    db.prepare(
      `UPDATE automations SET lifecycle_status=?, next_run_at=?, dispatch_attempts=0,
      retry_at=NULL, last_error=NULL, updated_at=? WHERE automation_id=?`,
    ).run(complete ? 'completed' : 'active', complete ? null : next, now, automationId);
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
    groupScheduleActor: (id) => {
      const { roomId, characterId, anchorAt } = groupScheduleActor(db, id);
      return { roomId, characterId, anchorAt };
    },
    teamAutomationActor: (id) => teamAutomationActor(db, id),
    listAutomations() {
      return (
        db
          .prepare(
            `SELECT ${columns} FROM automations ORDER BY created_at DESC, automation_id DESC`,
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
        const source = prepareGroupSchedule(db, input);
        if (source?.existingId) {
          const existing = getAutomation(source.existingId);
          if (!existing) fail('automation-missing', '本轮创建的群聊计划已被删除');
          return existing;
        }
        if (source) {
          if (
            input.nextRunAt === null ||
            (input.endAt != null && Math.max(input.nextRunAt, input.now) > input.endAt)
          )
            fail('automation-schedule-empty', '计划在截止前没有可执行的时间，请重新约定时间');
          if (input.nextRunAt < input.now - AUTOMATION_MISFIRE_GRACE_MS)
            fail('automation-schedule-stale', '约定的时间已过，请重新约定提醒时间');
        }
        if (
          Number(db.prepare('SELECT count(*) AS count FROM automations').get()!.count) >=
          AUTOMATION_CREATE_LIMIT
        )
          fail('automation-limit', `定时任务数量已达上限（${AUTOMATION_CREATE_LIMIT}）`);
        if (input.presetKind === 'morning-brief') {
          if (source || !input.ownerCharacterId)
            fail('automation-input', '角色晨报必须绑定团队私聊成员且不能用于群聊');
        } else if (input.presetConfig !== undefined) {
          fail('automation-input', '仅晨报预设支持预设配置');
        }
        if (
          !source &&
          input.ownerCharacterId &&
          !availableScheduleOwner(db, input.ownerCharacterId)
        )
          fail('automation-owner', '成员不在公司');
        if (
          input.teamExecutionId &&
          teamAutomationActor(db, input.teamExecutionId) !== input.ownerCharacterId
        )
          fail('automation-owner', '成员已变化');
        const ruleJson = input.scheduleRule ? JSON.stringify(input.scheduleRule) : null;
        try {
          db.prepare(
            `INSERT INTO automations (owner_character_id, automation_id, title, prompt, cron_expr, schedule_rule, workspace_id, permission_mode, origin,
               recurring, max_runs, end_at, run_count, lifecycle_status, next_run_at, dispatch_status, dispatch_attempts, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'active', ?, 'idle', 0, ?, ?)`,
          ).run(
            input.ownerCharacterId ?? null,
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
        if (presetsEnabled && input.presetKind === 'morning-brief') {
          const config = morningBriefPresetConfigSchema.parse(
            input.presetConfig ?? DEFAULT_MORNING_BRIEF_PRESET_CONFIG,
          );
          db.prepare(
            'UPDATE automations SET preset_kind=?, preset_config=? WHERE automation_id=?',
          ).run(input.presetKind, JSON.stringify(config), input.automationId);
        }
        if (source) saveGroupScheduleReceipt(db, input, source);
        if (projectBindings && input.workspaceId) {
          const binding = input.projectBinding ?? currentProjectBinding(db, input.workspaceId);
          if (binding)
            db.prepare('UPDATE automations SET project_binding=? WHERE automation_id=?').run(
              JSON.stringify(binding),
              input.automationId,
            );
        }
        return getAutomation(input.automationId)!;
      });
    },
    updateAutomation(input: AutomationUpdate) {
      return transact(() => {
        const previous = getAutomation(input.automationId);
        if (!previous) fail('automation-missing', '任务不存在');
        if (
          !previous.groupRoomId &&
          previous.ownerCharacterId &&
          input.lifecycleStatus === 'active' &&
          !availableScheduleOwner(db, previous.ownerCharacterId)
        )
          fail('automation-owner', '成员不在公司');
        if (
          previous.groupRoomId &&
          previous.ownerCharacterId &&
          previous.groupAudience &&
          input.lifecycleStatus === 'active'
        )
          assertGroupScheduleAvailable(
            db,
            previous.groupRoomId,
            previous.ownerCharacterId,
            previous.groupAudience,
          );
        if (
          input.teamExecutionId &&
          (previous.groupRoomId ||
            teamAutomationActor(db, input.teamExecutionId) !== previous.ownerCharacterId)
        )
          fail('automation-owner', '成员已变化');
        if (
          previous.ownerCharacterId &&
          (input.workspaceId !== undefined || input.permissionMode !== undefined)
        )
          fail('automation-input', '私聊提醒使用原会话环境');
        const endsChanged =
          input.recurring !== undefined || input.maxRuns !== undefined || input.endAt !== undefined;
        if (
          (input.lifecycleStatus || input.scheduleChanged || endsChanged) &&
          (previous.lifecycleStatus === 'completed' || previous.lifecycleStatus === 'failed')
        )
          fail('automation-lifecycle', '任务已结束');
        if (
          input.scheduleChanged &&
          (previous.dispatchStatus !== 'idle' ||
            db
              .prepare(
                `SELECT 1 FROM automation_runs WHERE automation_id=? AND ${ACTIVE_RUN} LIMIT 1`,
              )
              .get(input.automationId))
        )
          fail('automation-busy', '任务正在派发，稍后再修改调度');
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
        if (input.workspaceId !== undefined && input.workspaceId !== previous.workspaceId) {
          if (
            previous.dispatchStatus !== 'idle' ||
            db
              .prepare(
                `SELECT 1 FROM automation_runs WHERE automation_id=? AND ${ACTIVE_RUN} LIMIT 1`,
              )
              .get(input.automationId)
          )
            fail('automation-busy', '任务仍在派发或运行，请稍后更换项目');
          set('workspace_id', input.workspaceId);
          if (projectBindings) {
            const binding = input.workspaceId ? currentProjectBinding(db, input.workspaceId) : null;
            set('project_binding', binding ? JSON.stringify(binding) : null);
          }
        }
        if (input.permissionMode !== undefined) set('permission_mode', input.permissionMode);
        if (input.recurring !== undefined) set('recurring', input.recurring ? 1 : 0);
        if (input.maxRuns !== undefined) set('max_runs', input.maxRuns);
        if (input.endAt !== undefined) set('end_at', input.endAt);
        if (input.presetConfig !== undefined) {
          if (previous.presetKind !== 'morning-brief')
            fail('automation-input', '仅晨报预设支持修改预设配置');
          if (presetsEnabled) {
            set(
              'preset_config',
              JSON.stringify(morningBriefPresetConfigSchema.parse(input.presetConfig)),
            );
          }
        }
        if (input.lifecycleStatus !== undefined) set('lifecycle_status', input.lifecycleStatus);
        // 一次性槽可能在服务读取计划后已被认领；恢复不能把已消耗的槽写回来。
        if (
          input.nextRunAt !== undefined &&
          !(input.lifecycleStatus === 'active' && previous.nextRunAt == null)
        )
          set('next_run_at', input.nextRunAt);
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
        if (previous.groupRoomId && previous.ownerCharacterId && previous.groupAudience)
          assertGroupScheduleAvailable(
            db,
            previous.groupRoomId,
            previous.ownerCharacterId,
            previous.groupAudience,
          );
        else if (
          previous.ownerCharacterId &&
          !availableScheduleOwner(db, previous.ownerCharacterId)
        )
          fail('automation-owner', '成员不在公司');
        if (previous.lifecycleStatus !== 'failed')
          fail('automation-restart', '只有失败的任务可以重新排队');
        db.prepare(
          `UPDATE automations SET lifecycle_status='active', dispatch_status='idle', dispatch_attempts=0,
             retry_at=NULL, last_error=NULL, next_run_at=?, updated_at=? WHERE automation_id=?`,
        ).run(input.nextRunAt, input.now, input.automationId);
        return getAutomation(input.automationId)!;
      });
    },
    deleteAutomation(automationId: string, teamExecutionId?: string) {
      return transact(() => {
        if (
          teamExecutionId &&
          (getAutomation(automationId)?.groupRoomId ||
            teamAutomationActor(db, teamExecutionId) !==
              getAutomation(automationId)?.ownerCharacterId)
        )
          fail('automation-owner', '成员已变化');
        const pending = db
          .prepare(
            `SELECT i.session_id FROM automation_runs r JOIN session_inputs i ON i.input_id=r.team_input_id
            WHERE r.automation_id=? AND i.state='queued' LIMIT 1`,
          )
          .get(automationId);
        const changes = db
          .prepare('DELETE FROM automations WHERE automation_id = ?')
          .run(automationId).changes;
        if (pending) afterInputRemoval(db, String(pending.session_id));
        if (changes === 0) fail('automation-missing', '任务不存在');
      });
    },
    claimDueAutomations(input) {
      const { now, misfireGraceMs } = input;
      return transact(() => {
        const claims: DueAutomationClaim[] = [];
        suspendUnavailableSchedules(db, now);
        if (groupsEnabled) {
          const waiting = db
            .prepare(
              `SELECT r.run_id AS runId,a.automation_id AS automationId
            FROM automation_runs r JOIN automations a USING(automation_id) WHERE a.group_room_id IS NOT NULL
            AND r.dispatch_status='claimed' ORDER BY r.created_at,r.rowid`,
            )
            .all();
          for (const row of waiting)
            claims.push({
              run: getRun(String(row.runId))!,
              automation: getAutomation(String(row.automationId))!,
            });
        }
        // A run can finish between polls, after the next slot already passed.
        const overlaps = db
          .prepare(
            `SELECT ${columns},(SELECT max(r.updated_at) FROM automation_runs r
          WHERE r.automation_id=automations.automation_id AND (r.team_run_id IS NOT NULL
            ${groupsEnabled ? 'OR EXISTS(SELECT 1 FROM team_group_schedule_messages s WHERE s.run_id=r.run_id)' : ''})
            AND r.created_at<=automations.next_run_at AND r.updated_at>=automations.next_run_at) AS finishedAt
          FROM automations WHERE owner_character_id IS NOT NULL AND lifecycle_status='active' AND dispatch_status='idle' AND next_run_at<=?`,
          )
          .all(now) as unknown as (AutomationRow & { finishedAt: number | null })[];
        for (const row of overlaps)
          if (row.finishedAt !== null)
            db.prepare(
              'UPDATE automations SET next_run_at=?,updated_at=? WHERE automation_id=?',
            ).run(
              followupNextRunAt(decodeScheduleRule(row), row.finishedAt),
              now,
              row.automationId,
            );
        const busy = db
          .prepare(
            `SELECT ${columns} FROM automations WHERE owner_character_id IS NOT NULL AND lifecycle_status='active' AND dispatch_status IN ('claimed','dispatched') AND next_run_at<=?`,
          )
          .all(now) as unknown as AutomationRow[];
        for (const row of busy) {
          const next = followupNextRunAt(decodeScheduleRule(row), now);
          // A manual one-shot can still be waiting for admission. Keep its original slot
          // until admission consumes the plan or the queued run is withdrawn.
          if (next === null) continue;
          db.prepare('UPDATE automations SET next_run_at=?,updated_at=? WHERE automation_id=?').run(
            next,
            now,
            row.automationId,
          );
        }

        // 1. 退避到期的失败派发重新认领同一条台账行（不产生新触发槽）。
        const retries = db
          .prepare(
            `SELECT ${columns} FROM automations
             WHERE dispatch_status='failed_to_dispatch'
               AND retry_at IS NOT NULL AND retry_at <= ? AND ${NO_ACTIVE_RUN}`,
          )
          .all(now) as unknown as AutomationRow[];
        for (const row of retries) {
          const automation = decodeScheduleRule(row);
          const openRun = pendingRetryId(automation.automationId);
          if (!openRun) {
            // 台账行缺失属于数据不一致：复位派发位，让到期分支按 next_run_at 自愈。
            db.prepare(
              `UPDATE automations SET dispatch_status='idle', retry_at=NULL, updated_at=? WHERE automation_id=?`,
            ).run(now, automation.automationId);
            continue;
          }
          const run = getRun(openRun)!;
          if (automation.lifecycleStatus !== 'active' && run.trigger !== 'manual') continue;
          db.prepare(
            `UPDATE automation_runs SET dispatch_status='claimed', updated_at=? WHERE run_id=?`,
          ).run(now, openRun);
          db.prepare(
            `UPDATE automations SET dispatch_status='claimed', retry_at=NULL, updated_at=? WHERE automation_id=?`,
          ).run(now, automation.automationId);
          claims.push({
            run: getRun(openRun)!,
            automation: getAutomation(automation.automationId)!,
          });
        }

        // 2. 到期任务：先判终态与错过窗口，再建台账认领。
        const due = db
          .prepare(
            `SELECT ${columns} FROM automations
             WHERE lifecycle_status='active' AND dispatch_status='idle'
               AND next_run_at IS NOT NULL AND next_run_at <= ? AND ${NO_ACTIVE_RUN}`,
          )
          .all(now) as unknown as AutomationRow[];
        for (const row of due) {
          const automation = decodeScheduleRule(row);
          const scheduledAt = automation.nextRunAt!;

          // 有限次已跑满或下次槽位已过截止时间：不派发，直接收尾。
          const exhausted =
            !automation.scheduleRule?.once &&
            automation.maxRuns != null &&
            automation.runCount >= automation.maxRuns;
          const pastEnd = automation.endAt != null && scheduledAt > automation.endAt;
          if (exhausted || pastEnd) {
            db.prepare(
              `UPDATE automations SET next_run_at=NULL, lifecycle_status='completed', updated_at=? WHERE automation_id=?`,
            ).run(now, automation.automationId);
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
            const next = followupNextRunAt(automation, now);
            db.prepare(
              `UPDATE automations SET next_run_at=?, lifecycle_status=?, updated_at=? WHERE automation_id=?`,
            ).run(next, next == null ? 'completed' : 'active', now, automation.automationId);
            continue;
          }

          // 晨报未读防堆积：上一条晨报仍未查看且期间无其他对话时，记 skipped 并推进至下次。
          if (
            automation.presetKind === 'morning-brief' &&
            automation.ownerCharacterId &&
            hasUnreadMorningBrief(db, automation.automationId, automation.ownerCharacterId)
          ) {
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
            const next = followupNextRunAt(automation, now);
            db.prepare(
              `UPDATE automations SET next_run_at=?, lifecycle_status=?, updated_at=? WHERE automation_id=?`,
            ).run(next, next == null ? 'completed' : 'active', now, automation.automationId);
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
            `UPDATE automations SET dispatch_status=?, next_run_at=?, updated_at=? WHERE automation_id=?`,
          ).run(
            created ? 'claimed' : 'idle',
            followupNextRunAt(automation, now),
            now,
            automation.automationId,
          );
          if (created)
            queueTeamSchedule(db, automation, `${automation.automationId}:${scheduledAt}`, now);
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
        if (
          automation.dispatchStatus !== 'idle' ||
          db
            .prepare(
              `SELECT 1 FROM automation_runs WHERE automation_id=? AND ${ACTIVE_RUN} LIMIT 1`,
            )
            .get(input.automationId)
        )
          return null;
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
        if (automation.groupRoomId && automation.ownerCharacterId && automation.groupAudience)
          assertGroupScheduleAvailable(
            db,
            automation.groupRoomId,
            automation.ownerCharacterId,
            automation.groupAudience,
          );
        else if (
          automation.ownerCharacterId &&
          !availableScheduleOwner(db, automation.ownerCharacterId)
        )
          fail('automation-owner', '成员不在公司');
        queueTeamSchedule(db, automation, input.runId, input.now);
        return getRun(input.runId)!;
      });
    },
    markAutomationDispatched(input) {
      return transact(() => {
        const run = getRun(input.runId);
        if (!run) fail('automation-run-missing', '台账行不存在');
        if (run.dispatchStatus === 'dispatched') return;
        recordDispatch(run, input.sessionId, input.now, persistedDispatch(run));
      });
    },
    markAutomationDispatchFailed(input) {
      return transact(() => {
        const run = getRun(input.runId);
        if (!run) fail('automation-run-missing', '台账行不存在');
        if (run.dispatchStatus === 'dispatched') return 'dispatched';
        const durable = persistedDispatch(run);
        if (durable) {
          recordDispatch(run, durable.sessionId, input.now, durable);
          return 'dispatched';
        }
        db.prepare(
          `UPDATE automation_runs SET dispatch_status='failed_to_dispatch', attempts=(SELECT dispatch_attempts+1 FROM automations WHERE automation_id=automation_runs.automation_id), error=?, updated_at=? WHERE run_id=?`,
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
        return 'failed';
      });
    },
    recoverAutomations(input) {
      const { now } = input;
      return transact(() => {
        suspendUnavailableSchedules(db, now);
        if (groupsEnabled) {
          const admitted = db
            .prepare(
              `SELECT s.room_id,s.message_id FROM team_group_schedule_messages s
            JOIN automation_runs r USING(run_id) WHERE r.outcome='running'`,
            )
            .all();
          for (const row of admitted)
            settleGroupSchedule(db, String(row.room_id), String(row.message_id), now);
        }
        const plans = db
          .prepare('SELECT automation_id AS id FROM automations WHERE owner_character_id IS NULL')
          .all() as {
          id: string;
        }[];
        for (const { id } of plans) {
          const plan = getAutomation(id)!;
          const pending = pendingRetryId(id);
          if (!pending && plan.retryAt != null) {
            db.prepare(
              `UPDATE automations SET retry_at=NULL, dispatch_attempts=0, last_error='应用重启，派发结果未知',
              updated_at=? WHERE automation_id=?`,
            ).run(now, id);
          }
          const open = db
            .prepare(
              `SELECT ${RUN_COLUMNS} FROM automation_runs
            WHERE automation_id=? AND (${ACTIVE_RUN} OR dispatch_status='failed_to_dispatch') ORDER BY rowid`,
            )
            .all(id) as unknown as AutomationRun[];
          // 只撤回能归属到末次失败写入的计划终态。时间和错误均来自同一事务；
          // 旧的成功运行仍可补计数，但不能改变后一次独立失败的原因或计划。
          const failedRun =
            plan.lifecycleStatus === 'failed'
              ? db
                  .prepare(
                    'SELECT run_id AS id FROM automation_runs WHERE automation_id=? ORDER BY rowid DESC LIMIT 1',
                  )
                  .get(id)?.id
              : null;
          for (const run of open) {
            const durable = persistedDispatch(run);
            if (durable) {
              recordDispatch(run, durable.sessionId, now, durable);
              if (
                run.runId === failedRun &&
                run.dispatchStatus === 'failed_to_dispatch' &&
                run.error === plan.lastError &&
                run.updatedAt === plan.updatedAt
              ) {
                restorePlanAfterDispatch(id, now);
              }
            } else if (run.outcome === 'running') {
              db.prepare(
                `UPDATE automation_runs SET dispatch_status='dispatched', outcome='stopped', error='应用重启，运行已中断', updated_at=?
                WHERE run_id=?`,
              ).run(now, run.runId);
            } else if (
              run.dispatchStatus === 'claimed' ||
              (run.runId === pending &&
                !(run.attempts > 0 || run.error === AUTOMATION_NO_MODEL_ERROR))
            ) {
              // 新数据在确认无会话运行后才递增 attempts。旧版只有无模型这一个明确的前置失败。
              db.prepare(
                `UPDATE automation_runs SET dispatch_status='failed_to_dispatch', error='应用重启，派发结果未知',
                updated_at=? WHERE run_id=?`,
              ).run(now, run.runId);
              if (plan.lifecycleStatus !== 'failed' && (!pending || run.runId === pending)) {
                db.prepare(
                  `UPDATE automations SET retry_at=NULL, dispatch_attempts=0,
                  last_error='应用重启，派发结果未知', updated_at=? WHERE automation_id=?`,
                ).run(now, id);
              }
            }
          }
          refreshOccupancy(id, now);
        }
        // 一次性任务的槽位在重启核对中已被消耗（派发结果未知），不再有下次运行：收尾。
        db.prepare(
          `UPDATE automations SET lifecycle_status='completed', updated_at=?
           WHERE owner_character_id IS NULL AND lifecycle_status IN ('active','paused') AND recurring=0 AND next_run_at IS NULL AND dispatch_status='idle'`,
        ).run(now);
      });
    },
    settleAutomationRun(input) {
      return transact(() => {
        const run = db
          .prepare(
            `SELECT ${runColumns} FROM automation_runs WHERE team_input_id IS NULL AND session_id=? AND outcome='running'
             ${groupsEnabled ? 'AND NOT EXISTS(SELECT 1 FROM team_group_schedule_messages s WHERE s.run_id=automation_runs.run_id)' : ''}
             ORDER BY created_at DESC, run_id DESC LIMIT 1`,
          )
          .get(input.sessionId) as unknown as AutomationRun | undefined;
        if (!run) {
          // 运行可能先于派发回执完成，包括数据库未能提交回执的情况。
          const receipt = db
            .prepare(
              `SELECT request_key AS requestKey FROM runs
            WHERE session_id=? AND request_key LIKE 'automation-%' ORDER BY started_at LIMIT 1`,
            )
            .get(input.sessionId) as { requestKey: string } | undefined;
          if (!receipt || sessionIdForRequest(receipt.requestKey) !== input.sessionId) return false;
          const claim = getRun(receipt.requestKey.slice('automation-'.length));
          if (claim?.dispatchStatus !== 'claimed') return false;
          const durable = persistedDispatch(claim);
          if (!durable || durable.outcome === 'running') return false;
          recordDispatch(claim, durable.sessionId, input.now, durable);
          return true;
        }
        const durable = persistedDispatch(run);
        if (durable) {
          if (durable.outcome === 'running') return false;
          recordDispatch(run, durable.sessionId, input.now, durable);
          return true;
        }
        // 兼容没有持久会话运行的调用方；同一会话的其他聊天轮次不能代为结算。
        if (db.prepare('SELECT 1 FROM runs WHERE session_id=? LIMIT 1').get(input.sessionId))
          return false;
        db.prepare(
          `UPDATE automation_runs SET outcome=?, error=?, updated_at=? WHERE run_id=?`,
        ).run(
          input.outcome satisfies Exclude<AutomationRunOutcome, 'running'>,
          input.error?.slice(0, 2048) ?? null,
          input.now,
          run.runId,
        );
        refreshOccupancy(run.automationId, input.now);
        return true;
      });
    },
    listAutomationRuns(input) {
      const cursor = input.before ?? null;
      const rows = db
        .prepare(
          `SELECT ${runColumns} FROM automation_runs WHERE automation_id = ?
           ${cursor ? 'AND (created_at, run_id) < (?, ?)' : ''}
           ORDER BY created_at DESC, run_id DESC LIMIT ?`,
        )
        .all(
          input.automationId,
          ...(cursor ? [cursor.createdAt, cursor.runId] : []),
          input.limit + 1,
        ) as unknown as AutomationRun[];
      const more = rows.length > input.limit;
      const pending = pendingRetryId(input.automationId);
      const items = rows.slice(0, input.limit).map((row) => ({
        ...decodeRun(row),
        ...(row.runId === pending ? { pendingRetry: true } : {}),
      }));
      const last = items.at(-1);
      const page: AutomationRunPage = {
        items,
        nextCursor: more && last ? { createdAt: last.createdAt, runId: last.runId } : null,
      };
      return page;
    },
    deleteAutomationRun(runId: string) {
      return transact(() => {
        const run = getRun(runId);
        if (!run) fail('automation-run-missing', '台账行不存在');
        if (
          run.dispatchStatus === 'claimed' ||
          run.outcome === 'running' ||
          pendingRetryId(run.automationId) === runId
        )
          fail('automation-busy', '派发、运行和等待重试中的记录不能删除');
        db.prepare('DELETE FROM automation_runs WHERE run_id=?').run(runId);
      });
    },
    pruneAutomationRuns(input) {
      return transact(() => {
        const plans = db.prepare('SELECT automation_id AS id FROM automations').all() as {
          id: string;
        }[];
        const prune = db.prepare(`DELETE FROM automation_runs WHERE run_id IN (
          SELECT run_id FROM automation_runs WHERE automation_id=? ORDER BY created_at DESC, run_id DESC LIMIT -1 OFFSET ?
        ) AND dispatch_status<>'claimed' AND coalesce(outcome,'')<>'running' AND run_id IS NOT ?`);
        for (const { id } of plans) prune.run(id, input.keepPerAutomation, pendingRetryId(id));
      });
    },
    getMorningBriefSnapshot(input) {
      return getMorningBriefSnapshot(db, input);
    },
  };
}
