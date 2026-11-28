import { z } from 'zod';
import type { ToolPromptLanguage } from './tool-prompt-language.ts';
import {
  AUTOMATION_CREATE_LIMIT,
  AUTOMATION_INTERVAL_MAX,
  automationCreateInputSchema,
  automationScheduleRuleSchema,
  automationScheduleRuleUnitSchema,
  groupScheduleAudienceSchema,
} from '../automations.ts';

/**
 * 会话内定时任务工具（Automation 工具）。
 *
 * 模型可创建、列出与删除定时任务；调度语义（cron/间隔/相对延迟）与
 * 管理页共用一套服务层归一化，这里只做参数形状的收口。
 * 创建绑定当前会话的工作区与权限档位；管理页可随时修改或删除。
 */

export const automationToolInputSchemaForLanguage = (language: ToolPromptLanguage) => {
  const zh = language === 'zh-CN';
  const descriptions = zh
    ? {
        action:
          'create=创建定时任务，list=列出可管理任务，update/pause/resume/delete=按 ID 修改、暂停、恢复或删除',
        title: '任务标题（创建必填）',
        prompt: '到点后要执行的指令内容（创建必填）：写清楚这一轮要做什么',
        cronExpr:
          '5 段 cron 表达式（分 时 日 月 周，本地时区）。与 intervalUnit/relativeDelayMinutes 互斥',
        intervalUnit:
          '「每 N 单位」的单位：minute/hourly/daily/weekly/monthly/yearly，需配 interval',
        interval: `重复间隔（1-${AUTOMATION_INTERVAL_MAX}），需配 intervalUnit`,
        relativeDelayMinutes: '一次性「N 分钟后」执行；与 cronExpr/intervalUnit 互斥',
        recurring: '是否无限重复，默认 true；false 表示有限次（配合 maxRuns）',
        maxRuns: 'recurring=false 时的总执行次数（默认 1）',
        automationId: '修改、暂停、恢复或删除的任务 ID',
      }
    : {
        action:
          'create = create a scheduled task, list = list available tasks, update/pause/resume/delete = manage by ID',
        title: 'Task title (required for create)',
        prompt: 'Instructions to run when the task fires (required for create)',
        cronExpr:
          '5-field cron expression (minute hour day-of-month month day-of-week, local timezone). Mutually exclusive with intervalUnit/relativeDelayMinutes',
        intervalUnit:
          'Unit for "every N units": minute/hourly/daily/weekly/monthly/yearly; pair with interval',
        interval: `Repeat interval (1-${AUTOMATION_INTERVAL_MAX}); pair with intervalUnit`,
        relativeDelayMinutes:
          'One-shot "in N minutes"; mutually exclusive with cronExpr/intervalUnit',
        recurring: 'Whether it repeats forever (default true); false means a finite number of runs',
        maxRuns: 'Total runs when recurring=false (default 1)',
        automationId: 'ID of the task to update, pause, resume, or delete',
      };
  return z
    .object({
      action: z
        .enum(['create', 'list', 'update', 'pause', 'resume', 'delete'])
        .describe(descriptions.action),
      title: z.string().min(1).max(120).optional().describe(descriptions.title),
      prompt: z.string().min(1).max(8000).optional().describe(descriptions.prompt),
      cronExpr: z.string().min(1).max(64).optional().describe(descriptions.cronExpr),
      intervalUnit: automationScheduleRuleUnitSchema.optional().describe(descriptions.intervalUnit),
      interval: z
        .number()
        .int()
        .min(1)
        .max(AUTOMATION_INTERVAL_MAX)
        .optional()
        .describe(descriptions.interval),
      relativeDelayMinutes: z
        .number()
        .int()
        .min(1)
        .max(60 * 24 * 365)
        .optional()
        .describe(descriptions.relativeDelayMinutes),
      recurring: z.boolean().optional().describe(descriptions.recurring),
      maxRuns: z.number().int().min(1).max(1000).optional().describe(descriptions.maxRuns),
      automationId: z.string().min(1).max(128).optional().describe(descriptions.automationId),
    })
    .strict()
    .superRefine((value, ctx) => {
      if (value.action === 'create') {
        if (!value.title || !value.prompt)
          ctx.addIssue({
            code: 'custom',
            message: zh ? '创建需要 title 与 prompt' : 'create requires title and prompt',
          });
        if (!value.cronExpr && !value.intervalUnit && value.relativeDelayMinutes === undefined)
          ctx.addIssue({
            code: 'custom',
            message: zh
              ? '创建需要 cronExpr、intervalUnit+interval 或 relativeDelayMinutes 之一'
              : 'create requires one of cronExpr, intervalUnit+interval, or relativeDelayMinutes',
          });
      }
      if (value.action !== 'create' && value.action !== 'list' && !value.automationId)
        ctx.addIssue({
          code: 'custom',
          message: zh ? '此操作需要 automationId' : 'This action requires automationId',
        });
    });
};

export const automationToolInputSchema = automationToolInputSchemaForLanguage('en-US');
export type AutomationToolInput = z.infer<typeof automationToolInputSchema>;

export const groupScheduleToolInputSchema = automationCreateInputSchema
  .pick({
    title: true,
    prompt: true,
    cronExpr: true,
    intervalUnit: true,
    interval: true,
    relativeDelayMinutes: true,
    recurring: true,
    maxRuns: true,
    endAt: true,
  })
  .extend({ audience: groupScheduleAudienceSchema })
  .strict();

/** 给模型与聊天卡片看的任务摘要；调度短语由界面从 cron/scheduleRule 渲染。 */
export const automationToolItemSchema = z
  .object({
    automationId: z.string().min(1).max(128),
    title: z.string().min(1).max(120),
    cronExpr: z.string().min(1).max(64),
    scheduleRule: automationScheduleRuleSchema.nullish(),
    nextRunAt: z.number().int().positive().nullable(),
    lifecycleStatus: z.enum(['active', 'paused', 'completed', 'failed']),
  })
  .strict();
export type AutomationToolItem = z.infer<typeof automationToolItemSchema>;

export const automationToolResultSchema = z
  .object({
    type: z.literal('automation'),
    action: z.enum(['create', 'list', 'update', 'pause', 'resume', 'delete']),
    /** create/delete 的目标任务；list 时缺省。 */
    automation: automationToolItemSchema.optional(),
    /** list 的全部任务（含所有生命周期状态）。 */
    automations: z.array(automationToolItemSchema).max(AUTOMATION_CREATE_LIMIT).optional(),
    /** 面向模型的一行说明；错误语义由执行异常承载。 */
    message: z.string().min(1).max(500),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.action === 'list' && !value.automations)
      ctx.addIssue({ code: 'custom', message: 'list 结果缺少 automations' });
    if (value.action !== 'list' && !value.automation)
      ctx.addIssue({ code: 'custom', message: '结果缺少 automation' });
  });
export type AutomationToolResult = z.infer<typeof automationToolResultSchema>;

export type AutomationToolResultSummary = AutomationToolResult;
