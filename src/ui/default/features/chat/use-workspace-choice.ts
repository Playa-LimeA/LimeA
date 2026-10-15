import { useCallback, useRef, useState } from 'react';
import type { DesktopApi } from '../../../../shared/contracts/app';
import type { ChatSession } from '../../../../shared/contracts/chat';
import type {
  PermissionMode,
  Workspace,
  WorkspaceSelection,
} from '../../../../shared/contracts/workspaces';

export interface Draft {
  id: string;
  workspace: Workspace | null;
  mode: PermissionMode;
  content: string;
  accepted?: boolean;
}
export const DRAFT_CACHE_LIMIT = 32;
export function useWorkspaceChoice(services: DesktopApi) {
  const [selection, setSelection] = useState<WorkspaceSelection | null>(null);
  const [draft, setDraft] = useState<Draft>(() => ({
    id: crypto.randomUUID(),
    workspace: null,
    mode: 'auto',
    content: '',
  }));
  const drafts = useRef(new Map<string, Draft>());
  const current = useRef(draft);
  const prune = useCallback(() => {
    for (const key of drafts.current.keys()) {
      if (drafts.current.size <= DRAFT_CACHE_LIMIT) break;
      if (key !== current.current.id) drafts.current.delete(key);
    }
  }, []);
  const update = useCallback(
    (id: string, patch: Partial<Draft>) => {
      const previous =
        drafts.current.get(id) ?? (current.current.id === id ? current.current : null);
      if (!previous) return;
      if (previous.accepted && patch.workspace !== undefined) return;
      const next = { ...previous, ...patch };
      drafts.current.delete(id);
      drafts.current.set(id, next);
      if (current.current.id === id) {
        current.current = next;
        setDraft(next);
      }
      prune();
    },
    [prune],
  );
  const refresh = useCallback(async () => {
    const result = await services.getWorkspaces();
    setSelection(result);
    return result;
  }, [services]);
  const switchDraft = useCallback(
    (id: string, session?: ChatSession) => {
      drafts.current.set(current.current.id, current.current);
      const next = drafts.current.get(id) ?? {
        id,
        workspace:
          session?.workspaceId && session.workspaceRoot
            ? {
                workspaceId: session.workspaceId,
                root: session.workspaceRoot,
                kind: 'project' as const,
                visible: true,
                lastSelectedAt: 0,
              }
            : null,
        mode: session?.permissionMode ?? 'auto',
        content: '',
      };
      current.current = next;
      drafts.current.delete(id);
      drafts.current.set(id, next);
      prune();
      setDraft(next);
    },
    [prune],
  );
  return {
    selection,
    draft,
    current,
    refresh,
    applySelection: setSelection,
    startNew: () => switchDraft(crypto.randomUUID()),
    open: (sessionId: string, session?: ChatSession) =>
      switchDraft(`session:${sessionId}`, session),
    update,
    setContent: (content: string) => update(current.current.id, { content }),
    setMode: (mode: PermissionMode) => update(current.current.id, { mode }),
    async choose() {
      const id = current.current.id;
      drafts.current.set(id, current.current);
      const workspace = await services.chooseWorkspace(id);
      if (workspace) {
        update(id, { workspace });
        await refresh();
      }
    },
    async select(workspaceId: string) {
      const id = current.current.id;
      const workspace = await services.selectWorkspace(workspaceId);
      update(id, { workspace });
      await refresh();
    },
  };
}
