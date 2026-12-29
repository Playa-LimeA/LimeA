import type { MessageImage, MessageImageInput } from '../../../../shared/contracts/local-images';

export const WORKSPACE_ENTRY_IDS = [
  'files',
  'conversation',
  'browser',
  'computer',
  'terminal',
  'review',
  'miniApp',
  'miniGame',
  'subagents',
] as const;
export type WorkspaceEntry = (typeof WORKSPACE_ENTRY_IDS)[number];
export type WorkspacePanelTab =
  | { kind: 'entry'; id: WorkspaceEntry }
  | { kind: 'file'; id: string; path: string }
  | { kind: 'plugin'; id: string; panelId: string }
  | { kind: 'image'; id: string; path: string; input: MessageImageInput; snapshot: MessageImage };

export function imagePanelTab(
  input: MessageImageInput,
  snapshot: MessageImage,
): Extract<WorkspacePanelTab, { kind: 'image' }> {
  return {
    kind: 'image',
    id: JSON.stringify(['image', input.sessionId, input.messageId, input.source]),
    path: snapshot.path ?? input.source,
    input,
    snapshot,
  };
}

export function filePanelTab(path: string): WorkspacePanelTab {
  return { kind: 'file', id: JSON.stringify(['file', path]), path };
}

/** 插件独立标签按面板 ID 去重；身份带前缀，不会与内置入口或文件路径相撞。 */
export function pluginPanelTab(panelId: string): Extract<WorkspacePanelTab, { kind: 'plugin' }> {
  return { kind: 'plugin', id: JSON.stringify(['plugin', panelId]), panelId };
}

/** 文件标签沿用文件控制器的规范路径及十二份预算，外层只组合功能标签；插件标签排在其后。 */
export function workspacePanelTabs(
  entries: readonly WorkspaceEntry[],
  paths: readonly string[],
  pluginPanelIds: readonly string[] = [],
): WorkspacePanelTab[] {
  const files = [...new Set(paths)].map(filePanelTab);
  const tabs = [...new Set(entries)].flatMap<WorkspacePanelTab>((id) =>
    id === 'files' ? [...files, { kind: 'entry', id }] : [{ kind: 'entry', id }],
  );
  const plugins = [...new Set(pluginPanelIds)].map(pluginPanelTab);
  return [...(entries.includes('files') ? tabs : [...tabs, ...files]), ...plugins];
}

/** 关闭后台标签保留当前选择；关闭活动标签先选右邻，没有右邻时选左邻。 */
export function tabAfterClose(
  tabs: readonly WorkspacePanelTab[],
  activeId: string | null,
  closedId: string,
): WorkspacePanelTab | null {
  if (activeId !== closedId) return tabs.find((tab) => tab.id === activeId) ?? null;
  const index = tabs.findIndex((tab) => tab.id === closedId);
  return tabs[index + 1] ?? tabs[index - 1] ?? null;
}
