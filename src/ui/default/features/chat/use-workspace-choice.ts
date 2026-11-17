import { useCallback, useRef, useState } from 'react';
import type { DesktopApi } from '../../../../shared/contracts/app';
import type { ActiveConversationMode } from '../../../../shared/conversation-modes';
import type { ChatSession } from '../../../../shared/contracts/chat';
import type {
  PermissionMode,
  Workspace,
  WorkspaceSelection,
} from '../../../../shared/contracts/workspaces';

export interface Draft {
  command?:
    import('../../../../shared/contracts/conversation-commands').ConversationCommandId | undefined;
  inputContext?:
    import('../../../../shared/contracts/message-input-context.ts').MessageInputContext | undefined;
  id: string;
  workspace: Workspace | null;
  mode: PermissionMode;
  content: string;
  accepted?: boolean;
  modeChosen?: boolean;
}
export const DRAFT_CACHE_LIMIT = 32;
export function useWorkspaceChoice(services: DesktopApi, mode: ActiveConversationMode = 'work') {
  const [selection, setSelection] = useState<WorkspaceSelection | null>(null);
  const [draft, setDraft] = useState<Draft>(() => ({
    id: crypto.randomUUID(),
    workspace: null,
    mode: 'auto',
    content: '',
  }));
  const drafts = useRef(new Map<string, Draft>());
  const current = useRef(draft);
  const defaultMode = useRef<PermissionMode>('auto');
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
  const applySelection = useCallback(
    (result: WorkspaceSelection) => {
      defaultMode.current = result.defaultPermissionMode ?? 'auto';
      setSelection(result);
      const active = current.current;
      if (!active.id.startsWith('session:') && !active.accepted && !active.modeChosen)
        update(active.id, { mode: defaultMode.current });
    },
    [update],
  );
  const refresh = useCallback(async () => {
    const result = await services.getWorkspaces(mode);
    applySelection(result);
    return result;
  }, [services, mode, applySelection]);
  const setDefaultPermission = useCallback(
    (mode: PermissionMode, applyToDraft = true) => {
      defaultMode.current = mode;
      setSelection((previous) =>
        previous ? { ...previous, defaultPermissionMode: mode } : previous,
      );
      const active = current.current;
      if (applyToDraft && !active.id.startsWith('session:') && !active.accepted)
        update(active.id, { mode, modeChosen: false });
    },
    [update],
  );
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
        mode: session?.permissionMode ?? defaultMode.current,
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
    applySelection,
    setDefaultPermission,
    startNew: () => switchDraft(crypto.randomUUID()),
    open: (sessionId: string, session?: ChatSession) =>
      switchDraft(`session:${sessionId}`, session),
    update,
    clearSubmittedDraft: (submitted: Draft) => {
      const stored =
        drafts.current.get(submitted.id) ??
        (current.current.id === submitted.id ? current.current : null);
      // Object identity is the local revision: editing and even editing back creates a new draft.
      if (stored === submitted)
        update(submitted.id, { content: '', inputContext: undefined, command: undefined });
    },
    setInputContext: (inputContext: Draft['inputContext']) =>
      update(current.current.id, { inputContext }),
    setContent: (content: string) => update(current.current.id, { content }),
    setMode: (mode: PermissionMode) => update(current.current.id, { mode, modeChosen: true }),
    async choose() {
      const id = current.current.id;
      drafts.current.set(id, current.current);
      const workspace = await services.chooseWorkspace(id, mode);
      if (workspace) {
        update(id, { workspace });
        await refresh();
      }
    },
    async select(workspaceId: string) {
      const id = current.current.id;
      const workspace = await services.selectWorkspace(workspaceId, mode);
      update(id, { workspace });
      await refresh();
    },
  };
}
