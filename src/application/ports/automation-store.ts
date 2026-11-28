import type {
  Automation,
  AutomationLifecycleStatus,
  AutomationPresetKind,
  AutomationRun,
  AutomationRunOutcome,
  AutomationRunPage,
  AutomationScheduleRule,
  GroupScheduleAudience,
  MorningBriefPresetConfig,
} from '../../shared/contracts/automations.ts';
import type { PermissionMode, ProjectBinding } from '../../shared/contracts/workspaces.ts';

/** 晨报触发时从 SQLite 读取的最小只读元数据快照（绝不含会话正文、题面、命令或路径）。 */
export interface MorningBriefSnapshot {
  automationId: string;
  ownerCharacterId: string;
  presetConfig: MorningBriefPresetConfig;
  todayAutomations: Array<{
    title: string;
    nextRunAt: number;
    category: 'work' | 'self' | 'member' | 'group';
    label?: string | undefined;
  }>;
  pendingQuestions: {
    total: number;
    sources: Array<{ kind: 'work' | 'member' | 'self'; label: string }>;
  };
  pendingApprovals: {
    total: number;
    byKind: Record<string, number>;
    sources: Array<{ kind: 'work' | 'member' | 'self'; label: string }>;
  };
  teamWorkTasks: {
    waitingUserTotal: number;
    items: Array<{
      title: string;
      status: string;
      isCurrentOwner: boolean;
    }>;
  };
  queuedColleagueNotesCount: number;
}

/** 新任务落库入参；schedule/nextRunAt 由服务层归一化后传入。 */
export interface AutomationInsert {
  groupSchedule?: { executionId: string; audience: GroupScheduleAudience };
  teamExecutionId?: string;
  ownerCharacterId?: string;
  presetKind?: AutomationPresetKind;
  presetConfig?: MorningBriefPresetConfig;
  automationId: string;
  title: string;
  prompt: string;
  cronExpr: string;
  scheduleRule?: AutomationScheduleRule;
  workspaceId: string | null;
  projectBinding?: ProjectBinding;
  permissionMode: PermissionMode;
  origin: 'page' | 'chat';
  recurring: boolean;
  maxRuns?: number;
  endAt?: number;
  nextRunAt: number | null;
  now: number;
}

/** 编辑入参；未提供字段保持不变，显式 null 清空；nextRunAt 由服务层重算后传入。 */
export interface AutomationUpdate {
  teamExecutionId?: string;
  automationId: string;
  title?: string;
  prompt?: string;
  cronExpr?: string;
  scheduleRule?: AutomationScheduleRule | null;
  workspaceId?: string | null;
  permissionMode?: PermissionMode;
  recurring?: boolean;
  maxRuns?: number | null;
  endAt?: number | null;
  lifecycleStatus?: Extract<AutomationLifecycleStatus, 'active' | 'paused'>;
  nextRunAt?: number | null;
  /** 修改调度需要事务内复核占用；恢复只调整未来槽位。 */
  scheduleChanged?: boolean;
  presetConfig?: MorningBriefPresetConfig;
  now: number;
}

/** 一次到期认领：claimed 的台账行 + 认领后的任务快照（nextRunAt 已推进）。 */
export interface DueAutomationClaim {
  run: AutomationRun;
  automation: Automation;
}

export interface AutomationStore {
  groupScheduleActor(
    executionId: string,
  ): Promise<{ roomId: string; characterId: string; anchorAt: number }>;
  teamAutomationActor(executionId: string): Promise<string>;
  listAutomations(): Promise<Automation[]>;
  getAutomation(automationId: string): Promise<Automation | null>;
  insertAutomation(input: AutomationInsert): Promise<Automation>;
  updateAutomation(input: AutomationUpdate): Promise<Automation>;
  /** failed 终态的任务重新排队；nextRunAt 由服务层按当前时钟重算。 */
  restartAutomation(input: {
    automationId: string;
    nextRunAt: number | null;
    now: number;
  }): Promise<Automation>;
  deleteAutomation(automationId: string, teamExecutionId?: string): Promise<void>;

  /**
   * 认领到期任务（事务）：
   * - 有限次跑完 / 超过截止时间 → lifecycle=completed，不派发；
   * - nextRunAt 早于 now−misfireGraceMs → 记 skipped 台账并推进，不补跑；
   * - 到期 → 建 claimed 台账行（runId 幂等）、置 claimed、推进 nextRunAt（一次性任务清空）；
   * - failed_to_dispatch 且 retryAt 到期 → 重新认领同一条台账行。
   */
  claimDueAutomations(input: {
    now: number;
    misfireGraceMs: number;
  }): Promise<DueAutomationClaim[]>;

  /** 手动「立即运行」：占用派发位并建 manual 台账行；已有未结束派发时返回 null。 */
  insertManualRun(input: {
    automationId: string;
    runId: string;
    now: number;
  }): Promise<AutomationRun | null>;

  markAutomationDispatched(input: { runId: string; sessionId: string; now: number }): Promise<void>;
  /** retryAt=null 表示退避耗尽的终态失败：任务转 failed。 */
  markAutomationDispatchFailed(input: {
    runId: string;
    error: string;
    retryAt: number | null;
    now: number;
  }): Promise<'failed' | 'dispatched'>;

  /**
   * 按已持久化的会话运行核对派发。保留确认未启动的退避，结果未知时不自动重放。
   */
  recoverAutomations(input: { now: number }): Promise<void>;

  /** 会话运行结束时按 sessionId 回写 outcome；找不到待结算行返回 false。 */
  settleAutomationRun(input: {
    sessionId: string;
    outcome: Exclude<AutomationRunOutcome, 'running'>;
    error?: string;
    now: number;
  }): Promise<boolean>;

  listAutomationRuns(input: {
    automationId: string;
    limit: number;
    before?: { createdAt: number; runId: string } | null;
  }): Promise<AutomationRunPage>;

  deleteAutomationRun(runId: string): Promise<void>;

  /** 每个任务只保留最近 keepPerAutomation 条台账。 */
  pruneAutomationRuns(input: { keepPerAutomation: number }): Promise<void>;

  /** 仅当 team-schedule 属于晨报预设时返回有界、隔离的只读元数据快照，否则返回 null。 */
  getMorningBriefSnapshot(input: {
    inputId: string;
    sessionId: string;
    now: number;
  }): Promise<MorningBriefSnapshot | null>;
}
