import type { ChatApi } from '../../../../../shared/contracts/chat';
import type { ChatToolView } from '../../../../../shared/contracts/tools/read';

export interface ToolRendererProps {
  partId: string;
  // 展示兜底支持未知名称；后台工具声明与 IPC 校验仍只开放 Read。
  view: Omit<ChatToolView, 'name'> & { name: string };
  sessionId: string;
  getToolResult: ChatApi['getToolResult'];
  preferences: Map<string, boolean>;
}
