import type { ChatApi } from '../../../../../shared/contracts/chat';
import type { ChatToolView } from '../../../../../shared/contracts/tools/read';

export interface ToolRendererProps {
  partId: string;
  // 展示兜底支持未知名称；后台仍按已注册工具和运行授权校验。
  view: Omit<ChatToolView, 'name'> & { name: string };
  sessionId: string;
  getToolResult: ChatApi['getToolResult'];
  preferences: Map<string, boolean>;
}

/** Built-in renderers are selected by the registry; plugin arguments remain opaque. */
export function builtinToolInput(
  view: ToolRendererProps['view'],
): import('../../../../../shared/contracts/tools/tool').BuiltinToolInput | undefined {
  return view.name.startsWith('plugin_')
    ? undefined
    : (view.input as
        import('../../../../../shared/contracts/tools/tool').BuiltinToolInput | undefined);
}
