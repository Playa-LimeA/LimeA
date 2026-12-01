import { useCallback, useRef, useState } from 'react';
import type { DesktopApi } from '../../../../shared/contracts/app';
import type { ActiveConversationMode } from '../../../../shared/conversation-modes';
import type { ChatSession } from '../../../../shared/contracts/chat';
import type {
  PermissionMode,
  Workspace,
  WorkspaceSelection,
} from '../../../../shared/contracts/workspaces';

const LAST_WORK_PROJECT_KEY = 'limea.last-work-project';

function readLastWorkProject(): string | undefined {
  try {
    return localStorage.getItem(LAST_WORK_PROJECT_KEY) ?? undefined;
  } catch {
    return undefined;
  }
}

function rememberWorkProject(workspace: Workspace): void {
  try {
    if (workspace.kind === 'project')
      localStorage.setItem(LAST_WORK_PROJECT_KEY, workspace.workspaceId);
    else localStorage.removeItem(LAST_WORK_PROJECT_KEY);
  } catch {
    // 本地偏好写入失败时，当前草稿仍可使用已经选中的目录。
  }
}

export interface Draft {
  command?:
    import('../../../../shared/contracts/conversation-commands').ConversationCommandId | undefined;
  inputContext?:
    import('../../../../shared/contracts/message-input-context.ts').MessageInputContext | undefined;
  id: string;
  workspace: Workspace | null;
  rememberedWorkspaceId?: string | undefined;
  workspaceRequest?: symbol | undefined;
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
    rememberedWorkspaceId: mode === 'work' ? readLastWorkProject() : undefined,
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
    (result: WorkspaceSelection, draftId?: string) => {
      defaultMode.current = result.defaultPermissionMode ?? 'auto';
      setSelection(result);
      const active = current.current;
      if (active.id.startsWith('session:') || active.accepted) return;
      const patch: Partial<Draft> = {};
      if (!active.modeChosen) patch.mode = defaultMode.current;
      if (active.id === draftId && active.rememberedWorkspaceId) {
        patch.workspace =
          result.recent.find(
            (workspace) =>
              workspace.workspaceId === active.rememberedWorkspaceId && workspace.available,
          ) ?? null;
        patch.rememberedWorkspaceId = undefined;
      }
      if (patch.mode !== undefined || patch.workspace !== undefined) update(active.id, patch);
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
    (id: string, session?: ChatSession, rememberedWorkspaceId?: string) => {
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
        rememberedWorkspaceId,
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
  const setWorkspace = (id: string, workspace: Workspace) => {
    update(id, { workspace, rememberedWorkspaceId: undefined, workspaceRequest: undefined });
    if (mode === 'work' && current.current.id === id && !current.current.accepted)
      rememberWorkProject(workspace);
  };
  return {
    selection,
    draft,
    current,
    refresh,
    applySelection,
    setDefaultPermission,
    startNew: (restoreProject = true) =>
      switchDraft(
        crypto.randomUUID(),
        undefined,
        restoreProject && mode === 'work' ? readLastWorkProject() : undefined,
      ),
    open: (sessionId: string, session?: ChatSession) =>
      switchDraft(`session:${sessionId}`, session),
    update,
    setWorkspace,
    rememberUsedProject(workspaceId?: string | null) {
      if (mode !== 'work' || !workspaceId) return;
      const workspace = selection?.recent.find((item) => item.workspaceId === workspaceId);
      if (workspace?.available) rememberWorkProject(workspace);
    },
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
    async select(workspaceId: string) {
      const { id, accepted } = current.current;
      if (accepted) return;
      const request = Symbol();
      update(id, { workspaceRequest: request, rememberedWorkspaceId: undefined });
      try {
        const workspace = await services.selectWorkspace(workspaceId, mode);
        if (drafts.current.get(id)?.workspaceRequest !== request) return;
        setWorkspace(id, workspace);
      } catch (cause) {
        if (current.current.id === id && current.current.workspaceRequest === request) throw cause;
        return;
      } finally {
        if (drafts.current.get(id)?.workspaceRequest === request)
          update(id, { workspaceRequest: undefined });
      }
      await refresh();
    },
  };
}
