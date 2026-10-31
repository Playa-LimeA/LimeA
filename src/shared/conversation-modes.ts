import type { ToolName } from './contracts/tools/tool.ts';

/** 模式只组合共享能力；文件权限、沙箱和高影响操作确认仍由原有边界处理。 */
export const CONVERSATION_MODES = ['work', 'chat', 'learn', 'group'] as const;
export type ConversationMode = (typeof CONVERSATION_MODES)[number];
export const ACTIVE_CONVERSATION_MODES = ['work', 'chat', 'learn'] as const;
export type ActiveConversationMode = (typeof ACTIVE_CONVERSATION_MODES)[number];
export type WorkspaceCapability =
  'files' | 'conversation' | 'browser' | 'terminal' | 'review' | 'canvas' | 'miniApp';

export interface ConversationModeConfig {
  available: boolean;
  projects: boolean;
  automations: boolean;
  sessionStatus: boolean;
  detailsInitiallyOpen: boolean;
  panels: readonly WorkspaceCapability[];
  /** 新工具须在目标模式中显式启用，不能因注册到共享工具库而自动泄漏。 */
  tools: readonly ToolName[];
  prompt: 'work' | 'chat' | 'learn';
}

export const MODE_CONFIG: Readonly<Record<ConversationMode, ConversationModeConfig>> = {
  work: {
    available: true,
    projects: true,
    automations: true,
    sessionStatus: true,
    detailsInitiallyOpen: true,
    panels: ['files', 'conversation', 'browser', 'terminal', 'review', 'canvas', 'miniApp'],
    tools: [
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
      'Skill',
      'shell',
      'job',
    ],
    prompt: 'work',
  },
  chat: {
    available: true,
    projects: false,
    automations: false,
    sessionStatus: false,
    detailsInitiallyOpen: false,
    panels: ['files', 'review'],
    tools: ['Ask', 'Read', 'ReadImage', 'Glob', 'Grep', 'Write', 'Edit', 'WebFetch', 'WebSearch'],
    prompt: 'chat',
  },
  learn: {
    available: true,
    projects: false,
    automations: false,
    sessionStatus: false,
    detailsInitiallyOpen: false,
    panels: ['conversation'],
    tools: ['PopQuiz'],
    prompt: 'learn',
  },
  group: {
    available: false,
    projects: false,
    automations: false,
    sessionStatus: false,
    detailsInitiallyOpen: false,
    panels: [],
    tools: [],
    prompt: 'work',
  },
};

export function isActiveConversationMode(value: unknown): value is ActiveConversationMode {
  return value === 'work' || value === 'chat' || value === 'learn';
}

export function modeAllowsTool(mode: ConversationMode, name: string): boolean {
  const config = MODE_CONFIG[mode];
  return config.available && config.tools.some((tool) => tool === name);
}
