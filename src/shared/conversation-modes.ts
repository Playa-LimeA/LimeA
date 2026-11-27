import { browserTools } from './contracts/browser.ts';
import { memoryWriteTools } from './contracts/tools/memory.ts';
import { knowledgeTools } from './contracts/tools/knowledge.ts';
import type { ToolName } from './contracts/tools/tool.ts';
import type { ConversationMode } from './contracts/conversation-mode.ts';
import type { OutputViewType } from './contracts/output-view.ts';
export { CONVERSATION_MODES, type ConversationMode } from './contracts/conversation-mode.ts';

/** 模式只组合共享能力；文件权限、沙箱和高影响操作确认仍由原有边界处理。 */
export const ACTIVE_CONVERSATION_MODES = ['work', 'chat', 'learn'] as const;
export type ActiveConversationMode = (typeof ACTIVE_CONVERSATION_MODES)[number];
export type WorkspaceCapability =
  | 'files'
  | 'conversation'
  | 'browser'
  | 'terminal'
  | 'review'
  | 'miniApp'
  | 'miniGame'
  | 'subagents';

export interface ConversationModeConfig {
  available: boolean;
  projects: boolean;
  automations: boolean;
  sessionStatus: boolean;
  detailsInitiallyOpen: boolean;
  panels: readonly WorkspaceCapability[];
  /** 插件以 tab 声明的面板能否作为右侧独立标签打开；插件 modes 仍需同时允许。 */
  pluginTabs: boolean;
  /**
   * 右栏“侧边对话”：围绕主会话追问的独立会话，不开放任何工具。后台据此拒绝不允许的
   * 模式，界面入口仍由 panels 中的 conversation 决定，两者须一致。
   */
  sideChat: boolean;
  /** 新工具须在目标模式中显式启用，不能因注册到共享工具库而自动泄漏。 */
  tools: readonly ToolName[];
  prompt: 'work' | 'chat' | 'learn';
  outputViews: readonly OutputViewType[];
}

export const MODE_CONFIG: Readonly<Record<ConversationMode, ConversationModeConfig>> = {
  work: {
    available: true,
    projects: true,
    automations: true,
    sessionStatus: true,
    detailsInitiallyOpen: true,
    panels: ['files', 'conversation', 'browser', 'terminal', 'review', 'subagents'],
    pluginTabs: true,
    sideChat: true,
    tools: [
      'ContextArchive',
      ...memoryWriteTools,
      ...knowledgeTools,
      ...browserTools,
      'SpawnAgent',
      'GetAgent',
      'SendAgent',
      'WaitAgents',
      'StopAgent',
      'Ask',
      'Todo',
      'Automation',
      'Read',
      'ReadImage',
      'Glob',
      'Grep',
      'Write',
      'Edit',
      'WebFetch',
      'WebSearch',
      'GenerateImage',
      'Skill',
      'shell',
      'job',
    ],
    prompt: 'work',
    outputViews: ['image-list', 'timeline', 'distribution'],
  },
  chat: {
    available: true,
    projects: false,
    automations: false,
    sessionStatus: false,
    detailsInitiallyOpen: false,
    panels: ['files', 'review', 'miniGame'],
    pluginTabs: true,
    sideChat: false,
    tools: [
      'ContextArchive',
      ...memoryWriteTools,
      ...knowledgeTools,
      'Ask',
      'Read',
      'ReadImage',
      'Glob',
      'Grep',
      'Write',
      'Edit',
      'WebFetch',
      'WebSearch',
      'GenerateImage',
    ],
    prompt: 'chat',
    outputViews: ['image-list', 'timeline', 'distribution'],
  },
  learn: {
    available: true,
    projects: true,
    // 自动化记录还没有模式归属，从学习模式创建会按 work 派发并在学习侧栏看不到，先不开放。
    automations: false,
    sessionStatus: true,
    detailsInitiallyOpen: false,
    panels: ['files', 'conversation', 'browser', 'terminal', 'review'],
    pluginTabs: true,
    sideChat: true,
    // 除子代理与定时任务外与 Work 共用工具；子代理按 subagents-design 只在 Work 开放。
    tools: [
      'PopQuiz',
      'ContextArchive',
      ...memoryWriteTools,
      ...knowledgeTools,
      ...browserTools,
      'Ask',
      'Todo',
      'Read',
      'ReadImage',
      'Glob',
      'Grep',
      'Write',
      'Edit',
      'WebFetch',
      'WebSearch',
      'GenerateImage',
      'Skill',
      'shell',
      'job',
    ],
    prompt: 'learn',
    outputViews: ['image-list', 'timeline', 'distribution'],
  },
  group: {
    available: false,
    projects: false,
    automations: false,
    sessionStatus: false,
    detailsInitiallyOpen: false,
    panels: [],
    pluginTabs: false,
    sideChat: false,
    tools: [],
    prompt: 'work',
    outputViews: [],
  },
};

export function isActiveConversationMode(value: unknown): value is ActiveConversationMode {
  return value === 'work' || value === 'chat' || value === 'learn';
}

export function modeAllowsTool(mode: ConversationMode, name: string): boolean {
  const config = MODE_CONFIG[mode];
  return config.available && config.tools.some((tool) => tool === name);
}

/** 模式配置与插件声明取交集；插件安装本身不会新增模式能力。 */
export function panelAvailableInMode(
  panel: {
    placement: WorkspaceCapability | 'tab' | 'teamOffice';
    modes: readonly ConversationMode[];
  },
  mode: ConversationMode,
): boolean {
  const config = MODE_CONFIG[mode];
  return (
    panel.placement !== 'teamOffice' &&
    config.available &&
    (panel.placement === 'tab' ? config.pluginTabs : config.panels.includes(panel.placement)) &&
    panel.modes.includes(mode)
  );
}
