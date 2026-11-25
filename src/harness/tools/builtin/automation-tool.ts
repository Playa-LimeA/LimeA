import { isTeamDirectSession } from '../../../shared/contracts/team-direct.ts';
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
  AutomationUpdateInput,
} from '../../../shared/contracts/automations.ts';
import type { PermissionMode, ProjectBinding } from '../../../shared/contracts/workspaces.ts';

/** 工具依赖的最小服务面；由装配层注入自动化服务与 会话查询。 */
export interface AutomationToolServices {
  get(automationId: string): Promise<Automation>;
  create(
    input: AutomationCreateInput,
    ownerCharacterId?: string,
    executionId?: string,
    projectBinding?: ProjectBinding,
  ): Promise<Automation>;
  update(id: string, patch: AutomationUpdateInput, executionId?: string): Promise<Automation>;
  list(): Promise<Automation[]>;
  delete(automationId: string, executionId?: string): Promise<void>;
}

/**
 * 会话内定时任务工具。
 *
 * 只写定时任务定义与台账：不碰磁盘、网络、命令，因此不需要审批（见 tool-permissions）。
 * 创建绑定当前会话的工作区与权限档位，产生的任务在管理页可见、可删。
 */
export function createAutomationTool(options: {
  automations: AutomationToolServices;
  teamActor?: (executionId: string) => Promise<string>;
  resolveSession(sessionId: string): Promise<{
    workspaceId: string | null;
    permissionMode: PermissionMode | null;
    projectBinding?: ProjectBinding;
  } | null>;
}) {
  return {
    name: 'Automation' as const,
    description:
      'Manage scheduled tasks. Create one-time reminders with relativeDelayMinutes or repeating tasks with cronExpr or intervalUnit+interval. List first to find the task ID for edits, pause, resume or deletion. Team reminders return to the same private conversation.',
    descriptionByLanguage: {
      'zh-CN':
        '管理定时任务。一次性提醒用 relativeDelayMinutes，周期跟进用 cronExpr 或 intervalUnit+interval。修改、暂停、恢复或删除前可先列出任务查找编号。团队提醒会回到原私聊。',
    },
    inputSchema: automationToolInputSchema,
    inputSchemaByLanguage: { 'zh-CN': automationToolInputSchemaForLanguage('zh-CN') },
    async execute(input: unknown, scope: ToolScope) {
      const parsed = automationToolInputSchema.parse(input);
      const sessionId = scope.sessionId;
      if (!sessionId) throw new Error('automation-session-missing');

      let owner: string | undefined;
      if (isTeamDirectSession(sessionId)) {
        if (!scope.executionId || !options.teamActor) throw new Error('无效的私聊工具调用');
        owner = await options.teamActor(scope.executionId);
      }
      const teamExecutionId = owner ? scope.executionId : undefined;
      scope.signal.throwIfAborted();
      if (parsed.action === 'list') {
        const items = (await options.automations.list()).filter(
          (item) => item.ownerCharacterId === owner,
        );
        return automationToolResultSchema.parse({
          type: 'automation',
          action: 'list',
          automations: items.map(toToolItem),
          message: items.length === 0 ? '当前没有定时任务。' : `共 ${items.length} 条定时任务。`,
        });
      }

      if (parsed.action !== 'create') {
        const {
          action,
          automationId,
          title,
          prompt,
          cronExpr,
          intervalUnit,
          interval,
          relativeDelayMinutes,
          recurring,
          maxRuns,
        } = parsed;
        const target = await options.automations.get(automationId!);
        if (target.ownerCharacterId !== owner) throw new Error('任务不存在');
        scope.signal.throwIfAborted();
        let changed = target;
        if (action === 'delete')
          await options.automations.delete(target.automationId, teamExecutionId);
        else {
          const patch: AutomationUpdateInput =
            action === 'pause'
              ? { pause: true }
              : action === 'resume'
                ? { resume: true }
                : {
                    title,
                    prompt,
                    cronExpr,
                    intervalUnit,
                    interval,
                    relativeDelayMinutes,
                    recurring: recurring ?? (intervalUnit ? true : undefined),
                    maxRuns,
                    ...(cronExpr && !intervalUnit ? { scheduleRule: null } : {}),
                  };
          changed = await options.automations.update(target.automationId, patch, teamExecutionId);
        }
        const labels = { delete: '删除', update: '修改', pause: '暂停', resume: '恢复' } as const;
        return automationToolResultSchema.parse({
          type: 'automation',
          action,
          automation: toToolItem(changed),
          message: `已${labels[action]}定时任务「${changed.title}」。`,
        });
      }

      const session = owner ? null : await options.resolveSession(sessionId);
      const created = await options.automations.create(
        {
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
        },
        owner,
        teamExecutionId,
        session?.projectBinding,
      );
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
