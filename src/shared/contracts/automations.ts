import { z } from 'zod';
import { teamMemberId } from './team-messaging.ts';
import { permissionModeSchema, type PermissionMode, type ProjectBinding } from './workspaces.ts';

/**
 * 定时任务领域契约：任务定义、触发台账与创建/编辑入参。
 * 下次触发计算、间隔归一化等调度语义见 `src/shared/automations/`；
 * 持久化列名为 snake_case，这里是与界面和工具一致的 camelCase 形状。
 */

/** 单个任务索引允许保留的定时任务总数；所有生命周期状态都计入。 */
export const AUTOMATION_CREATE_LIMIT = 20;
export const AUTOMATION_RETRY_BACKOFF_MS = [60_000, 5 * 60_000, 15 * 60_000] as const;
export const AUTOMATION_NO_MODEL_ERROR = '当前没有可用的模型连接，已按退避重试';
export const AUTOMATION_TITLE_MAX_CHARS = 120;
export const AUTOMATION_PROMPT_MAX_CHARS = 8000;
export const AUTOMATION_MAX_RUNS_LIMIT = 1000;
/** 会话工具与表单共用的「每 N 单位」受控上限；领域层月度间隔上限另见调度模块。 */
export const AUTOMATION_INTERVAL_MAX = 200;

export const automationScheduleRuleUnitSchema = z.enum([
  'minute',
  'hourly',
  'daily',
  'weekly',
  'monthly',
  'yearly',
]);
export type AutomationScheduleRuleUnit = z.infer<typeof automationScheduleRuleUnitSchema>;

/** 自定义重复规则；调度以本字段为权威，cronExpr 仅作兼容展示。 */
export const automationScheduleRuleSchema = z
  .object({
    unit: automationScheduleRuleUnitSchema,
    interval: z
      .number()
      .int()
      .min(1)
      .max(365 * 24 * 60),
    once: z.literal(true).optional(),
    hour: z.number().int().min(0).max(23),
    minute: z.number().int().min(0).max(59),
    /** 计算锚点（创建/修改时刻，毫秒）；间隔型规则从锚点推进。 */
    anchorAt: z.number().int().positive(),
    /** 0-6，周日为 0。weekly 必填；monthly weekday 模式取第一个。 */
    weekdays: z.array(z.number().int().min(0).max(6)).min(1).max(7).optional(),
    monthDays: z.array(z.number().int().min(1).max(31)).min(1).max(31).optional(),
    /** 1-12 人类月份；yearly 用，缺省回退锚点月份。 */
    months: z.array(z.number().int().min(1).max(12)).min(1).max(12).optional(),
    monthlyMode: z.enum(['date', 'weekday']).optional(),
  })
  .strict()
  .refine((rule) => (rule.once ? rule.unit === 'minute' : rule.interval <= 1200), {
    message: '无效的调度间隔',
  });
export type AutomationScheduleRule = z.infer<typeof automationScheduleRuleSchema>;

export const automationLifecycleSchema = z.enum(['active', 'paused', 'completed', 'failed']);
export type AutomationLifecycleStatus = z.infer<typeof automationLifecycleSchema>;

/** 任务定义当前一轮的派发信息态。 */
export type AutomationDispatchStatus = 'idle' | 'claimed' | 'dispatched' | 'failed_to_dispatch';

export type AutomationTrigger = 'schedule' | 'manual';

/** 单次触发的派发结果（调度权威，驱动重试）；skipped=错过触发窗口。 */
export type AutomationRunDispatchStatus =
  'claimed' | 'dispatched' | 'failed_to_dispatch' | 'skipped';

/** 单次触发产出会话后的运行结果（由会话运行完成事件回写，仅用于展示）。 */
export type AutomationRunOutcome = 'running' | 'succeeded' | 'failed' | 'stopped';

/** 创建来源：管理页或会话内工具。 */
export type AutomationOrigin = 'page' | 'chat';

export const groupScheduleAudienceSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('self') }).strict(),
  z.object({ kind: z.literal('members'), memberIds: z.array(teamMemberId).min(1) }).strict(),
  z.object({ kind: z.literal('everyone') }).strict(),
]);
export type GroupScheduleAudience = z.infer<typeof groupScheduleAudienceSchema>;
export type SavedGroupScheduleAudience = Exclude<GroupScheduleAudience, { kind: 'self' }>;

export const automationPresetKindSchema = z.literal('morning-brief');
export type AutomationPresetKind = z.infer<typeof automationPresetKindSchema>;

export const morningBriefPresetConfigSchema = z
  .object({
    includeWeather: z.boolean(),
  })
  .strict();
export type MorningBriefPresetConfig = z.infer<typeof morningBriefPresetConfigSchema>;

export const DEFAULT_MORNING_BRIEF_PRESET_CONFIG: MorningBriefPresetConfig = {
  includeWeather: true,
};

/** 全局晨报设置（持久化于主进程设置存储，后台查询天气前必须复核）。 */
export const morningBriefSettingsSchema = z
  .object({
    weatherSearchAuthorized: z.boolean(),
  })
  .strict();
export type MorningBriefSettings = z.infer<typeof morningBriefSettingsSchema>;

export const DEFAULT_MORNING_BRIEF_SETTINGS: MorningBriefSettings = {
  weatherSearchAuthorized: false,
};

/** 一条定时任务定义 + 调度状态。 */
export interface Automation {
  /** A stable member identity for Team schedules. Missing for Work schedules. */
  ownerCharacterId?: string | undefined;
  ownerName?: string | undefined;
  groupRoomId?: string | undefined;
  groupAudience?: SavedGroupScheduleAudience | undefined;
  presetKind?: AutomationPresetKind | undefined;
  presetConfig?: MorningBriefPresetConfig | undefined;
  automationId: string;
  title: string;
  /** 5 段 cron，本地时区；展示兼容，调度以 scheduleRule 为权威。 */
  cronExpr: string;
  prompt: string;
  scheduleRule?: AutomationScheduleRule | undefined;
  /** null 表示跟随默认对话工作区。 */
  workspaceId: string | null;
  projectBinding?: ProjectBinding;
  permissionMode: PermissionMode;
  origin: AutomationOrigin;
  /** true=无限循环；false=有限次（配合 maxRuns）。 */
  recurring: boolean;
  maxRuns?: number | undefined;
  /** 重复的截止时间（本地日期日末，毫秒）。 */
  endAt?: number | undefined;
  /** 定时与手动派发的累计次数。 */
  runCount: number;
  lifecycleStatus: AutomationLifecycleStatus;
  nextRunAt?: number | undefined;
  lastRunAt?: number | undefined;
  dispatchStatus: AutomationDispatchStatus;
  dispatchAttempts: number;
  retryAt?: number | undefined;
  lastError?: string | undefined;
  createdAt: number;
  updatedAt: number;
}

/** 一次触发的运行历史 / runId 幂等台账。 */
export interface AutomationRun {
  /** `automationId:scheduledAt`（定时）或 `automationId:manual:uuid`（手动）。 */
  runId: string;
  automationId: string;
  trigger: AutomationTrigger;
  /** runId 内嵌的本轮理论触发时间（仅定时触发存在）。 */
  scheduledAt?: number | undefined;
  dispatchStatus: AutomationRunDispatchStatus;
  outcome?: AutomationRunOutcome | undefined;
  /** 派发成功后回填，用于历史跳转。 */
  sessionId?: string | undefined;
  groupMessageId?: string | undefined;
  error?: string | undefined;
  attempts: number;
  /** 正在等待下次重试的台账行，列表读取时由仓储判定。 */
  pendingRetry?: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface AutomationRunPage {
  items: AutomationRun[];
  nextCursor: { createdAt: number; runId: string } | null;
}

/** 创建入参；cronExpr / scheduleRule / interval carrier / relativeDelayMinutes 互斥，服务层归一化。 */
export const automationCreateInputSchema = z
  .object({
    title: z.string().trim().min(1).max(AUTOMATION_TITLE_MAX_CHARS),
    prompt: z.string().trim().min(1).max(AUTOMATION_PROMPT_MAX_CHARS),
    cronExpr: z.string().trim().min(1).max(64).optional(),
    scheduleRule: automationScheduleRuleSchema.optional(),
    /** 「每 N 单位」carrier；与 cronExpr/scheduleRule/relativeDelayMinutes 互斥。 */
    intervalUnit: automationScheduleRuleUnitSchema.optional(),
    interval: z.number().int().min(1).max(AUTOMATION_INTERVAL_MAX).optional(),
    /** 一次性「N 分钟后」；由服务层换算为锚定规则，不落库。 */
    relativeDelayMinutes: z
      .number()
      .int()
      .min(1)
      .max(60 * 24 * 365)
      .optional(),
    workspaceId: z.string().min(1).max(128).nullable().optional(),
    permissionMode: permissionModeSchema.optional(),
    origin: z.enum(['page', 'chat']).optional(),
    recurring: z.boolean().optional(),
    maxRuns: z.number().int().min(1).max(AUTOMATION_MAX_RUNS_LIMIT).nullable().optional(),
    endAt: z.number().int().positive().nullable().optional(),
    ownerCharacterId: teamMemberId.optional(),
    presetKind: automationPresetKindSchema.optional(),
    presetConfig: morningBriefPresetConfigSchema.optional(),
  })
  .strict();
export type AutomationCreateInput = z.infer<typeof automationCreateInputSchema>;

/** 编辑入参；未提供的字段保持不变，显式 null 清空。 */
export const automationUpdateInputSchema = z
  .object({
    title: z.string().trim().min(1).max(AUTOMATION_TITLE_MAX_CHARS).optional(),
    prompt: z.string().trim().min(1).max(AUTOMATION_PROMPT_MAX_CHARS).optional(),
    cronExpr: z.string().trim().min(1).max(64).optional(),
    scheduleRule: automationScheduleRuleSchema.nullable().optional(),
    relativeDelayMinutes: automationCreateInputSchema.shape.relativeDelayMinutes,
    intervalUnit: automationScheduleRuleUnitSchema.optional(),
    interval: z.number().int().min(1).max(AUTOMATION_INTERVAL_MAX).optional(),
    /** 恢复运行（paused→active）；调度随本次修改重算。 */
    resume: z.boolean().optional(),
    /** 暂停运行（active→paused）。 */
    pause: z.boolean().optional(),
    recurring: z.boolean().optional(),
    maxRuns: z.number().int().min(1).max(AUTOMATION_MAX_RUNS_LIMIT).nullable().optional(),
    endAt: z.number().int().positive().nullable().optional(),
    workspaceId: z.string().min(1).max(128).nullable().optional(),
    permissionMode: permissionModeSchema.optional(),
    presetConfig: morningBriefPresetConfigSchema.optional(),
  })
  .strict();
export type AutomationUpdateInput = z.infer<typeof automationUpdateInputSchema>;

/** 会话内工具与管理页共用的手动「立即运行」结果。 */
export type AutomationRunNowResult = 'queued' | 'duplicate' | 'failed';

/** 定时任务管理 API（渲染进程 → 主进程 → 后台）。 */
export interface AutomationsApi {
  listAutomations(): Promise<Automation[]>;
  createAutomation(input: AutomationCreateInput): Promise<Automation>;
  updateAutomation(automationId: string, input: AutomationUpdateInput): Promise<Automation>;
  runAutomationNow(automationId: string): Promise<AutomationRunNowResult>;
  restartAutomation(automationId: string): Promise<Automation>;
  deleteAutomation(automationId: string): Promise<void>;
  listAutomationRuns(input: {
    automationId: string;
    limit?: number;
    before?: { createdAt: number; runId: string } | null;
  }): Promise<AutomationRunPage>;
  deleteAutomationRun(runId: string): Promise<void>;
}
