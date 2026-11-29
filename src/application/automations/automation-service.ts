import { randomUUID } from 'node:crypto';
import type { AutomationStore, DueAutomationClaim } from '../ports/automation-store.ts';
import type {
  Automation,
  AutomationCreateInput,
  AutomationRunNowResult,
  AutomationRunPage,
  AutomationScheduleRule,
  AutomationUpdateInput,
  GroupScheduleAudience,
} from '../../shared/contracts/automations.ts';
import {
  AUTOMATION_NO_MODEL_ERROR,
  AUTOMATION_RETRY_BACKOFF_MS,
  automationCreateInputSchema,
  automationUpdateInputSchema,
} from '../../shared/contracts/automations.ts';
import type { StartChatRunInput, StartChatRunResult } from '../../shared/contracts/chat.ts';
import type { UserProfile } from '../../shared/contracts/user-profile.ts';
import type { ChatModelConnection } from '../conversations/chat-service.ts';
import {
  StaleOneShotAutomationScheduleError,
  assertValidAutomationIntervalCarrier,
  assertValidAutomationScheduleRule,
  buildIntervalScheduleRule,
  buildRelativeDelaySchedule,
  isOneShotAutomation,
} from '../../shared/automations/automation-schedule.ts';
import {
  AUTOMATION_MISFIRE_GRACE_MS,
  computeAutomationNextRunAt,
  computeInitialAutomationNextRunAt,
  isValidCronExpr,
} from '../../shared/automations/automation-cron.ts';

export class AutomationServiceError extends Error {
  readonly code: string;
  constructor(code: string, message: string, cause?: unknown) {
    super(message, { cause });
    this.name = 'AutomationServiceError';
    this.code = code;
  }
}

/** 派发时向主进程实时解析的模型上下文（连接 + 用户档案快照）。 */
export interface AutomationModelContext {
  connection: ChatModelConnection;
  userProfile: UserProfile;
}

/** 到期轮询间隔；手动操作后 wake() 立即补一轮。 */
const TICK_MS = 30_000;
/** 每个任务保留的台账行数。 */
const RUNS_RETENTION = 100;
const PRUNE_INTERVAL_MS = 3_600_000;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createAutomationService(options: {
  store: AutomationStore;
  wakeGroup?: (roomId: string) => Promise<void>;
  onGroupScheduleChanged?: (roomId: string) => void;
  wakeTeam?: (id: string) => Promise<void>;
  startRun: (
    input: StartChatRunInput,
    connection: ChatModelConnection,
    profile?: UserProfile,
    projectBinding?: import('../../shared/contracts/workspaces.ts').ProjectBinding,
  ) => Promise<StartChatRunResult>;
  resolveModelConnection: () => Promise<AutomationModelContext | null>;
  now?: () => number;
  onError?: (error: unknown) => void;
}) {
  const clock = options.now ?? Date.now;
  let closed = false;
  let ticking = false;
  let again = false;
  let interval: ReturnType<typeof setInterval> | undefined;
  let wakeTimer: ReturnType<typeof setTimeout> | undefined;
  let disposal: Promise<void> | undefined;
  let lastPruneAt = 0;

  const retryDeadline = (attempts: number) => {
    const now = clock();
    const delay = AUTOMATION_RETRY_BACKOFF_MS[attempts];
    return { now, retryAt: delay === undefined ? null : now + delay };
  };

  const dispatchClaim = async (claim: DueAutomationClaim): Promise<boolean> => {
    if (claim.automation.groupRoomId) {
      if (claim.run.dispatchStatus === 'failed_to_dispatch' || !options.wakeGroup) return false;
      await options.wakeGroup(claim.automation.groupRoomId);
      return true;
    }
    if (claim.automation.ownerCharacterId) {
      if (claim.run.dispatchStatus === 'failed_to_dispatch') return false;
      await options.wakeTeam?.(claim.automation.ownerCharacterId);
      return true;
    }
    const context = await options.resolveModelConnection().catch(() => null);
    if (!context) {
      const status = await options.store.markAutomationDispatchFailed({
        runId: claim.run.runId,
        error: AUTOMATION_NO_MODEL_ERROR,
        ...retryDeadline(claim.automation.dispatchAttempts),
      });
      return status === 'dispatched';
    }
    let result: StartChatRunResult;
    try {
      // requestKey 与 runId 一一对应：派发重试命中同一确定性 sessionId，仓储按 request_key 幂等。
      result = await options.startRun(
        {
          sessionId: null,
          requestKey: `automation-${claim.run.runId}`,
          content: claim.automation.prompt,
          ...(claim.automation.workspaceId ? { workspaceId: claim.automation.workspaceId } : {}),
          permissionMode: claim.automation.permissionMode,
        },
        context.connection,
        context.userProfile,
        claim.automation.projectBinding,
      );
    } catch (error) {
      const status = await options.store.markAutomationDispatchFailed({
        runId: claim.run.runId,
        error: errorMessage(error),
        ...retryDeadline(claim.automation.dispatchAttempts),
      });
      return status === 'dispatched';
    }
    // 会话已受理。写回失败只重试这笔幂等写入，不重新启动会话。
    const receipt = { runId: claim.run.runId, sessionId: result.session.sessionId, now: clock() };
    try {
      await options.store.markAutomationDispatched(receipt);
    } catch (error) {
      reportError(error);
      try {
        await options.store.markAutomationDispatched(receipt);
      } catch (writeError) {
        reportError(writeError);
      }
    }
    return true;
  };

  const reportError = (error: unknown): void => {
    try {
      options.onError?.(error);
    } catch {
      /* 记录回调异常不能反向打断调度循环。 */
    }
  };

  const tick = async (): Promise<void> => {
    if (closed) return;
    if (ticking) {
      again = true;
      return;
    }
    ticking = true;
    try {
      const claims = await options.store.claimDueAutomations({
        now: clock(),
        misfireGraceMs: AUTOMATION_MISFIRE_GRACE_MS,
      });
      for (const claim of claims) {
        try {
          await dispatchClaim(claim);
        } catch (error) {
          reportError(error);
        }
      }
      const stamp = clock();
      if (stamp - lastPruneAt > PRUNE_INTERVAL_MS) {
        lastPruneAt = stamp;
        await options.store.pruneAutomationRuns({ keepPerAutomation: RUNS_RETENTION });
      }
    } catch (error) {
      reportError(error);
    } finally {
      ticking = false;
      if (again && !closed) {
        again = false;
        wake();
      }
    }
  };

  // 所有在途 tick 都登记进来：dispose 要等到最后一轮真实工作收口，而不是只等最新引用。
  const inFlight = new Set<Promise<void>>();
  const launch = (): void => {
    if (closed) return;
    const task = tick();
    inFlight.add(task);
    void task.finally(() => inFlight.delete(task));
  };

  /** 写入或手动运行后立即补一轮，不等下一个轮询窗口。 */
  function wake(): void {
    if (closed || wakeTimer) return;
    wakeTimer = setTimeout(() => {
      wakeTimer = undefined;
      launch();
    }, 0);
    wakeTimer.unref();
  }

  const normalizeCreateSchedule = (
    input: AutomationCreateInput,
    stamp: number,
  ): {
    cronExpr: string;
    scheduleRule: AutomationScheduleRule | undefined;
    recurring: boolean;
    maxRuns: number | undefined;
  } => {
    assertValidAutomationIntervalCarrier(input);
    if (input.relativeDelayMinutes !== undefined) {
      // 「N 分钟后」是一次性任务：锚定真实时钟，错过即终态。
      const delay = buildRelativeDelaySchedule(input.relativeDelayMinutes, stamp);
      return { ...delay, recurring: false, maxRuns: 1 };
    }
    if (input.intervalUnit !== undefined) {
      const cronExpr = input.cronExpr ?? '* * * * *';
      if (!isValidCronExpr(cronExpr))
        throw new AutomationServiceError('automation-cron-invalid', 'cron 表达式不合法');
      return {
        cronExpr,
        scheduleRule: buildIntervalScheduleRule(
          input.intervalUnit,
          input.interval!,
          cronExpr,
          stamp,
        ),
        recurring: true,
        maxRuns: undefined,
      };
    }
    const cronExpr = input.cronExpr;
    if (!cronExpr)
      throw new AutomationServiceError(
        'automation-schedule-missing',
        '缺少调度规则：需要 cronExpr、scheduleRule、intervalUnit 或 relativeDelayMinutes 之一',
      );
    if (!isValidCronExpr(cronExpr))
      throw new AutomationServiceError('automation-cron-invalid', 'cron 表达式不合法');
    const recurring = input.recurring ?? true;
    const maxRuns = recurring ? undefined : (input.maxRuns ?? 1);
    return { cronExpr, scheduleRule: input.scheduleRule, recurring, maxRuns };
  };

  const initialNextRunAt = (
    definition: {
      cronExpr: string;
      recurring: boolean;
      maxRuns: number | undefined;
      scheduleRule: AutomationScheduleRule | undefined;
    },
    at = clock(),
  ): number => {
    if (definition.scheduleRule) assertValidAutomationScheduleRule(definition.scheduleRule);
    let nextRunAt: number | null;
    try {
      nextRunAt = computeInitialAutomationNextRunAt(definition, at);
    } catch (error) {
      if (error instanceof StaleOneShotAutomationScheduleError)
        throw new AutomationServiceError('automation-schedule-stale', error.message);
      throw error;
    }
    if (nextRunAt == null)
      throw new AutomationServiceError('automation-schedule-empty', '调度规则没有未来的触发时间');
    return nextRunAt;
  };

  async function persistPlan(
    input: AutomationCreateInput,
    ownerCharacterId?: string,
    teamExecutionId?: string,
    projectBinding?: import('../../shared/contracts/workspaces.ts').ProjectBinding,
    group?: { executionId: string; audience: GroupScheduleAudience; anchorAt: number },
  ): Promise<Automation> {
    let parsed: AutomationCreateInput;
    try {
      parsed = automationCreateInputSchema.parse(input);
    } catch (error) {
      throw new AutomationServiceError('automation-input', errorMessage(error));
    }
    const effectiveOwnerCharacterId = ownerCharacterId ?? parsed.ownerCharacterId;
    if (parsed.presetKind === 'morning-brief') {
      if (group || !effectiveOwnerCharacterId) {
        throw new AutomationServiceError(
          'automation-input',
          '角色晨报必须绑定团队私聊成员且不能用于群聊',
        );
      }
    } else if (parsed.presetConfig !== undefined) {
      throw new AutomationServiceError('automation-input', '仅晨报预设支持预设配置');
    } else if (parsed.ownerCharacterId !== undefined) {
      // 页面入参只为晨报预设指定成员；其他团队提醒仍由成员本人在私聊中创建。
      throw new AutomationServiceError('automation-input', '仅晨报预设可从页面指定团队成员');
    }
    const stamp = clock();
    const schedule = normalizeCreateSchedule(parsed, group?.anchorAt ?? stamp);
    // Relative definitions share the source message's anchor. Only a new repeating
    // plan needs its first future slot relative to the actual time of creation.
    const nextRunAt =
      group && !isOneShotAutomation(schedule)
        ? computeAutomationNextRunAt(schedule, stamp)
        : initialNextRunAt(schedule, group?.anchorAt ?? stamp);
    let created: Automation;
    try {
      created = await options.store.insertAutomation({
        ...(group
          ? { groupSchedule: { executionId: group.executionId, audience: group.audience } }
          : {}),
        ...(effectiveOwnerCharacterId ? { ownerCharacterId: effectiveOwnerCharacterId } : {}),
        ...(teamExecutionId ? { teamExecutionId } : {}),
        ...(parsed.presetKind ? { presetKind: parsed.presetKind } : {}),
        ...(parsed.presetConfig ? { presetConfig: parsed.presetConfig } : {}),
        automationId: `automation-${randomUUID()}`,
        title: parsed.title,
        prompt: parsed.prompt,
        cronExpr: schedule.cronExpr,
        ...(schedule.scheduleRule ? { scheduleRule: schedule.scheduleRule } : {}),
        workspaceId: effectiveOwnerCharacterId ? null : (parsed.workspaceId ?? null),
        ...(projectBinding ? { projectBinding } : {}),
        permissionMode: effectiveOwnerCharacterId ? 'auto' : (parsed.permissionMode ?? 'auto'),
        origin: parsed.origin ?? 'page',
        recurring: schedule.recurring,
        ...(schedule.maxRuns != null ? { maxRuns: schedule.maxRuns } : {}),
        ...(parsed.endAt != null ? { endAt: parsed.endAt } : {}),
        nextRunAt,
        now: stamp,
      });
    } catch (error) {
      const detail = (error as { detail?: { code: string; message: string } } | null)?.detail;
      if (
        detail &&
        (detail.code === 'automation-limit' ||
          detail.code === 'automation-schedule-stale' ||
          detail.code === 'automation-schedule-empty')
      )
        throw new AutomationServiceError(detail.code, detail.message, error);
      throw error;
    }
    wake();
    if (created.groupRoomId) options.onGroupScheduleChanged?.(created.groupRoomId);
    return created;
  }

  return {
    /** 启动核对遗留派发，然后进入轮询循环。 */
    async initialize(): Promise<void> {
      if (closed || interval) return;
      await options.store.recoverAutomations({ now: clock() });
      lastPruneAt = clock();
      wake();
      interval = setInterval(launch, TICK_MS);
      interval.unref();
    },
    wake,
    async dispose(): Promise<void> {
      if (disposal) return disposal;
      closed = true;
      if (wakeTimer) clearTimeout(wakeTimer);
      if (interval) clearInterval(interval);
      disposal = Promise.allSettled([...inFlight]).then(() => undefined);
      return disposal;
    },
    list(): Promise<Automation[]> {
      return options.store.listAutomations();
    },
    async get(automationId: string): Promise<Automation> {
      const automation = await options.store.getAutomation(automationId);
      if (!automation) throw new AutomationServiceError('automation-missing', '任务不存在');
      return automation;
    },
    create(
      input: AutomationCreateInput,
      ownerCharacterId?: string,
      teamExecutionId?: string,
      projectBinding?: import('../../shared/contracts/workspaces.ts').ProjectBinding,
    ) {
      return persistPlan(input, ownerCharacterId, teamExecutionId, projectBinding);
    },
    async createGroupSchedule(
      executionId: string,
      input: AutomationCreateInput,
      audience: GroupScheduleAudience,
    ) {
      const actor = await options.store.groupScheduleActor(executionId);
      return persistPlan(
        { ...input, origin: 'chat', workspaceId: null, permissionMode: 'auto' },
        actor.characterId,
        undefined,
        undefined,
        { executionId, audience, anchorAt: actor.anchorAt },
      );
    },
    async update(
      automationId: string,
      input: AutomationUpdateInput,
      teamExecutionId?: string,
    ): Promise<Automation> {
      let parsed: AutomationUpdateInput;
      try {
        parsed = automationUpdateInputSchema.parse(input);
      } catch (error) {
        throw new AutomationServiceError('automation-input', errorMessage(error));
      }
      const previous = await this.get(automationId);
      const stamp = clock();
      if (parsed.relativeDelayMinutes !== undefined) {
        if (
          parsed.intervalUnit ||
          parsed.cronExpr ||
          parsed.interval !== undefined ||
          parsed.scheduleRule ||
          parsed.recurring ||
          (parsed.maxRuns != null && parsed.maxRuns !== 1)
        )
          throw new AutomationServiceError('automation-input', '一次性提醒只能指定一个调度');
        parsed = {
          ...parsed,
          ...buildRelativeDelaySchedule(parsed.relativeDelayMinutes, stamp),
          recurring: false,
          maxRuns: 1,
          endAt: null,
        };
      }
      const switchToPeriodic =
        previous.scheduleRule?.once === true &&
        parsed.intervalUnit === undefined &&
        parsed.scheduleRule === undefined &&
        (parsed.recurring === true || (parsed.maxRuns ?? 0) > 1);
      const scheduleTouched =
        switchToPeriodic ||
        parsed.cronExpr !== undefined ||
        parsed.scheduleRule !== undefined ||
        parsed.intervalUnit !== undefined;
      // 终态任务的调度不会再跑：改了也静默失效，必须在入口拒绝（失败任务走 restart 重新排队）。
      // 终态判断先于派发中判断：终态是更强的不变量，报错也应优先指向它。
      const endsTouched =
        parsed.recurring !== undefined ||
        parsed.maxRuns !== undefined ||
        parsed.endAt !== undefined;
      if (
        (scheduleTouched || endsTouched) &&
        (previous.lifecycleStatus === 'completed' || previous.lifecycleStatus === 'failed')
      )
        throw new AutomationServiceError(
          'automation-lifecycle',
          '任务已结束，调度与结束条件不可修改；请删除重建，失败任务可重新排队',
        );
      if (scheduleTouched && previous.dispatchStatus !== 'idle')
        throw new AutomationServiceError('automation-busy', '任务正在派发，稍后再修改调度');
      assertValidAutomationIntervalCarrier({
        intervalUnit: parsed.intervalUnit,
        interval: parsed.interval,
        scheduleRule: parsed.scheduleRule,
        cronExpr: parsed.cronExpr,
        recurring: parsed.recurring ?? previous.recurring,
        maxRuns: parsed.maxRuns,
      });

      const cronExpr = parsed.cronExpr ?? previous.cronExpr;
      let scheduleRule =
        parsed.scheduleRule === null ? undefined : (parsed.scheduleRule ?? previous.scheduleRule);
      if (scheduleRule && switchToPeriodic) {
        const { once: _once, ...periodicRule } = scheduleRule;
        scheduleRule = periodicRule;
        automationCreateInputSchema.shape.scheduleRule.parse(scheduleRule);
      }
      if (parsed.intervalUnit !== undefined) {
        if (!isValidCronExpr(cronExpr))
          throw new AutomationServiceError('automation-cron-invalid', 'cron 表达式不合法');
        scheduleRule = buildIntervalScheduleRule(
          parsed.intervalUnit,
          parsed.interval!,
          cronExpr,
          stamp,
        );
      } else if (parsed.cronExpr !== undefined && !isValidCronExpr(cronExpr)) {
        throw new AutomationServiceError('automation-cron-invalid', 'cron 表达式不合法');
      }
      const recurring = parsed.recurring ?? previous.recurring;
      // recurring=false 时 maxRuns 必须有值（0030 CHECK）；显式 null 清除回退到旧值或 1。
      const maxRuns = recurring ? undefined : (parsed.maxRuns ?? previous.maxRuns ?? 1);

      let lifecycleStatus: 'active' | 'paused' | undefined;
      if (parsed.pause) {
        if (previous.lifecycleStatus === 'completed' || previous.lifecycleStatus === 'failed')
          throw new AutomationServiceError('automation-lifecycle', '任务已结束，不能暂停');
        if (previous.lifecycleStatus === 'paused')
          throw new AutomationServiceError('automation-lifecycle', '任务已暂停');
        lifecycleStatus = 'paused';
      }
      if (parsed.resume) {
        if (previous.lifecycleStatus !== 'paused')
          throw new AutomationServiceError('automation-lifecycle', '只有暂停中的任务可以恢复');
        lifecycleStatus = 'active';
      }

      let nextRunAt: number | null | undefined = previous.nextRunAt;
      if (scheduleTouched) {
        nextRunAt = initialNextRunAt({ cronExpr, recurring, maxRuns, scheduleRule });
      }
      if (parsed.resume && previous.nextRunAt != null) {
        // 恢复时按当前时钟重排，避免落回暂停前的过期槽位被记错过。
        nextRunAt = computeAutomationNextRunAt({ cronExpr, scheduleRule }, stamp);
      }

      const updated = await options.store.updateAutomation({
        ...(teamExecutionId ? { teamExecutionId } : {}),
        automationId,
        ...(parsed.title !== undefined ? { title: parsed.title } : {}),
        ...(parsed.prompt !== undefined ? { prompt: parsed.prompt } : {}),
        ...(scheduleTouched ? { cronExpr, scheduleRule: scheduleRule ?? null } : {}),
        ...(parsed.workspaceId !== undefined ? { workspaceId: parsed.workspaceId } : {}),
        ...(parsed.permissionMode !== undefined ? { permissionMode: parsed.permissionMode } : {}),
        ...(parsed.recurring !== undefined || parsed.maxRuns !== undefined
          ? { recurring, maxRuns: maxRuns ?? null }
          : {}),
        ...(parsed.endAt !== undefined ? { endAt: parsed.endAt } : {}),
        ...(parsed.presetConfig !== undefined ? { presetConfig: parsed.presetConfig } : {}),
        ...(lifecycleStatus ? { lifecycleStatus } : {}),
        ...(nextRunAt !== previous.nextRunAt ? { nextRunAt: nextRunAt ?? null } : {}),
        scheduleChanged: scheduleTouched,
        now: stamp,
      });
      wake();
      if (updated.groupRoomId) options.onGroupScheduleChanged?.(updated.groupRoomId);
      return updated;
    },
    async runNow(automationId: string): Promise<AutomationRunNowResult> {
      const automation = await this.get(automationId);
      if (automation.dispatchStatus !== 'idle') return 'duplicate';
      const runId = `${automationId}:manual:${randomUUID()}`;
      const run = await options.store.insertManualRun({
        automationId,
        runId,
        now: clock(),
      });
      if (!run) return 'duplicate';
      let queued = false;
      try {
        queued = await dispatchClaim({ run, automation });
      } catch (error) {
        reportError(error);
      }
      return queued ? 'queued' : 'failed';
    },
    async restart(automationId: string): Promise<Automation> {
      const previous = await this.get(automationId);
      const stamp = clock();
      const nextRunAt = isOneShotAutomation(previous)
        ? // 一次性任务失败后重启：立即补发一次。
          stamp
        : computeAutomationNextRunAt(previous, stamp);
      if (nextRunAt == null)
        throw new AutomationServiceError('automation-schedule-empty', '调度规则没有未来的触发时间');
      const restarted = await options.store.restartAutomation({
        automationId,
        nextRunAt,
        now: stamp,
      });
      wake();
      if (restarted.groupRoomId) options.onGroupScheduleChanged?.(restarted.groupRoomId);
      return restarted;
    },
    async delete(automationId: string, teamExecutionId?: string): Promise<void> {
      const previous = await this.get(automationId);
      try {
        await options.store.deleteAutomation(automationId, teamExecutionId);
        if (previous.groupRoomId) options.onGroupScheduleChanged?.(previous.groupRoomId);
      } catch (error) {
        // 并发删除（如派发失败路径刚收尾）以任务不存在收场即可。
        if (error instanceof Error && error.message.includes('任务不存在')) return;
        throw error;
      }
    },
    listRuns(input: {
      automationId: string;
      limit?: number;
      before?: { createdAt: number; runId: string } | null;
    }): Promise<AutomationRunPage> {
      return options.store.listAutomationRuns({
        automationId: input.automationId,
        limit: Math.min(Math.max(input.limit ?? 20, 1), 100),
        ...(input.before ? { before: input.before } : {}),
      });
    },
    deleteRun(runId: string): Promise<void> {
      return options.store.deleteAutomationRun(runId);
    },
    /** 会话运行结束事件：按 sessionId 结算台账 outcome。 */
    onRunFinished(event: {
      sessionId: string;
      status: 'completed' | 'cancelled' | 'failed';
      errorCode?: string;
    }): void {
      const outcome =
        event.status === 'completed'
          ? 'succeeded'
          : event.status === 'cancelled'
            ? 'stopped'
            : 'failed';
      void (async () => {
        try {
          await options.store.settleAutomationRun({
            sessionId: event.sessionId,
            outcome,
            ...(event.errorCode ? { error: event.errorCode } : {}),
            now: clock(),
          });
        } catch (error) {
          reportError(error);
        }
      })();
    },
  };
}

export type AutomationService = ReturnType<typeof createAutomationService>;
