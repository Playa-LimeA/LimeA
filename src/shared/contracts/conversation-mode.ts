/** 轻量模式标识契约，供插件清单等数据层使用，不依赖工具配置。 */
export const CONVERSATION_MODES = ['work', 'chat', 'learn', 'group'] as const;
export type ConversationMode = (typeof CONVERSATION_MODES)[number];
