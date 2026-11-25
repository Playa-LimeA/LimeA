import { dialog, ipcMain, type IpcMainInvokeEvent } from 'electron';
import { z } from 'zod';
import { DESKTOP_IPC } from '../../shared/protocol/desktop-ipc';
import { projectEditorSchema, type Workspace } from '../../shared/contracts/workspaces';
import type { createBackendHost } from '../backend/backend-host';
import type { WindowManager } from '../windows/window-manager';
import { canonicalWorkspace } from '../../infrastructure/filesystem/workspace-path';

const formIdSchema = z.uuid();
const modeSchema = z.enum(['work', 'chat', 'learn']);

export function registerProjectEditorIpc(options: {
  backend: ReturnType<typeof createBackendHost>;
  windows: WindowManager;
  ownRequest: (event: IpcMainInvokeEvent) => () => boolean;
}) {
  type Editor = {
    id: string;
    current: () => boolean;
    paths: Set<string>;
    picking: boolean;
    saving: boolean;
  };
  let editor: Editor | undefined;
  function getEditor(event: IpcMainInvokeEvent, input: unknown) {
    options.ownRequest(event);
    return editor?.id === formIdSchema.parse(input) && editor.current() ? editor : undefined;
  }
  ipcMain.handle(DESKTOP_IPC.openProjectEditor, (event, input: unknown) => {
    const current = options.ownRequest(event);
    editor = {
      id: formIdSchema.parse(input),
      current,
      paths: new Set(),
      picking: false,
      saving: false,
    };
  });
  ipcMain.handle(DESKTOP_IPC.closeProjectEditor, (event, input: unknown) => {
    if (getEditor(event, input)) editor = undefined;
  });
  ipcMain.handle(DESKTOP_IPC.pickProjectFolders, async (event, input: unknown) => {
    const form = getEditor(event, input);
    if (!form || form.picking || form.saving) return [];
    form.picking = true;
    try {
      const result = await dialog.showOpenDialog(options.windows.getMainWindow()!, {
        properties: ['openDirectory', 'multiSelections'],
      });
      if (result.canceled || editor !== form || !form.current()) return [];
      const paths = await Promise.all(result.filePaths.map(canonicalWorkspace));
      if (editor !== form || !form.current()) return [];
      for (const path of paths) form.paths.add(path);
      return [...new Set(paths)];
    } finally {
      form.picking = false;
    }
  });
  ipcMain.handle(
    DESKTOP_IPC.saveProject,
    async (event, formId: unknown, raw: unknown, mode: unknown) => {
      const form = getEditor(event, formId);
      if (!form || form.picking || form.saving) throw new Error('项目编辑窗口已失效');
      const input = projectEditorSchema.parse(raw);
      const conversationMode = modeSchema.parse(mode);
      form.saving = true;
      try {
        const previous = input.projectId
          ? await options.backend.request<Workspace>({
              type: 'get-project',
              projectId: input.projectId,
            })
          : null;
        const existing = new Set(previous?.folders?.map(({ path }) => path));
        if (input.folders.some((path) => !form.paths.has(path) && !existing.has(path)))
          throw new Error('请通过系统目录选择框添加文件夹');
        if (
          input.restore &&
          (!previous || previous.root !== input.primary || !form.paths.has(input.primary))
        )
          throw new Error('请重新选择项目的主要文件夹');
        const registered = !input.projectId
          ? await options.backend.request<Workspace | null>({
              type: 'find-project-by-primary',
              root: input.primary,
            })
          : null;
        if (editor !== form || !form.current()) throw new Error('项目编辑窗口已失效');
        if (registered) return { status: 'existing', workspace: registered };
        const saved = await options.backend.request<Workspace>({
          type: 'save-project',
          input,
          conversationMode,
        });
        if (editor === form) editor = undefined;
        return { status: 'saved', workspace: saved };
      } finally {
        form.saving = false;
      }
    },
  );
  return () => {
    editor = undefined;
    ipcMain.removeHandler(DESKTOP_IPC.openProjectEditor);
    ipcMain.removeHandler(DESKTOP_IPC.closeProjectEditor);
    ipcMain.removeHandler(DESKTOP_IPC.pickProjectFolders);
    ipcMain.removeHandler(DESKTOP_IPC.saveProject);
  };
}
