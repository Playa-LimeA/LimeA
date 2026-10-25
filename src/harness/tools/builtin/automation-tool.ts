import type { ToolScope } from '../../ports/tool.ts';
import {
  automationToolInputSchema,
  automationToolInputSchemaForLanguage,
  automationToolResultSchema,
  type AutomationToolItem,
} from '../../../shared/contracts/tools/automation.ts';
import type {
  Automation,
  AutomationCreateInput,
} from '../../../shared/contracts/automations.ts';
import type { PermissionMode } from '../../../shared/contracts/workspaces.ts';

/** 工具依赖的最小服务面；由装配层注入自动化服务与 会话查询。 */
export interface AutomationToolServices {
  get(automationId: string): Promise<Automation>;
  create(input: AutomationCreateInput): Promise<Automation>;
  list(): Promise<Automation[]>;
  delete(automationId: string): Promise<void>;
}

/**
 * 会话内定时任务工具。
 *
 * 只写定时任务定义与台账：不碰磁盘、网络、命令，因此不需要审批（见 tool-permissions）。
 * 创建绑定当前会话的工作区与权限档位，产生的任务在管理页可见、可删。
 */
export function createAutomationTool(options: {
  automations: AutomationToolServices;
  resolveSession(
    sessionId: string,
  ): Promise<{ workspaceId: string | null; permissionMode: PermissionMode | null } | null>;
}) {
  return {
    name: 'Automation' as const,
    description:
      'Create, list, or delete scheduled tasks (automations) that start a new chat session and run a prompt on a schedule. Provide exactly one schedule form: a 5-field cron expression, an intervalUnit+interval pair (e.g. every 20 minutes), or relativeDelayMinutes for a one-shot reminder. Creation binds the current session workspace and permission mode; the user can review, edit, or delete tasks in the automation page.',
    descriptionByLanguage: {
      'zh-CN':
        '创建、列出或删除定时任务：任务到点会新建一个会话并按指令跑一轮。调度方式三选一：5 段 cron 表达式、intervalUnit+interval（如每 20 分钟）、或 relativeDelayMinutes（一次性提醒）。创建会绑定当前会话的工作区与权限档位；用户可以在定时任务页查看、修改或删除。',
    },
    inputSchema: automationToolInputSchema,
    inputSchemaByLanguage: { 'zh-CN': automationToolInputSchemaForLanguage('zh-CN') },
    async execute(input: unknown, scope: ToolScope) {
      const parsed = automationToolInputSchema.parse(input);
      const sessionId = scope.sessionId;
      if (!sessionId) throw new Error('automation-session-missing');

      if (parsed.action === 'list') {
        const items = await options.automations.list();
        return automationToolResultSchema.parse({
          type: 'automation',
          action: 'list',
          automations: items.map(toToolItem),
          message:
            items.length === 0
              ? '当前没有定时任务。'
              : `共 ${items.length} 条定时任务。`,
        });
      }

      if (parsed.action === 'delete') {
        const automationId = parsed.automationId!;
        // 先取快照再删，删除结果卡片才有真实标题与调度。
        const target = await options.automations.get(automationId);
        await options.automations.delete(automationId);
        return automationToolResultSchema.parse({
          type: 'automation',
          action: 'delete',
          automation: toToolItem(target),
          message: `已删除定时任务「${target.title}」。`,
        });
      }

      const session = await options.resolveSession(sessionId);
      const created = await options.automations.create({
        title: parsed.title!,
        prompt: parsed.prompt!,
        ...(parsed.cronExpr !== undefined ? { cronExpr: parsed.cronExpr } : {}),
        ...(parsed.intervalUnit !== undefined ? { intervalUnit: parsed.intervalUnit } : {}),
        ...(parsed.interval !== undefined ? { interval: parsed.interval } : {}),
        ...(parsed.relativeDelayMinutes !== undefined
          ? { relativeDelayMinutes: parsed.relativeDelayMinutes }
          : {}),
        ...(parsed.recurring !== undefined ? { recurring: parsed.recurring } : {}),
        ...(parsed.maxRuns !== undefined ? { maxRuns: parsed.maxRuns } : {}),
        origin: 'chat',
        workspaceId: session?.workspaceId ?? null,
        ...(session?.permissionMode != null ? { permissionMode: session.permissionMode } : {}),
      });
      return automationToolResultSchema.parse({
        type: 'automation',
        action: 'create',
        automation: toToolItem(created),
        message: `已创建定时任务「${created.title}」，下次运行：${
          created.nextRunAt == null ? '无' : new Date(created.nextRunAt).toLocaleString('zh-CN')
        }。`,
      });
    },
  };
}

function toToolItem(automation: Automation): AutomationToolItem {
  return {
    automationId: automation.automationId,
    title: automation.title,
    cronExpr: automation.cronExpr,
    ...(automation.scheduleRule ? { scheduleRule: automation.scheduleRule } : {}),
    nextRunAt: automation.nextRunAt ?? null,
    lifecycleStatus: automation.lifecycleStatus,
  };
}
