import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { ConversationStore } from '../ports/conversation-store.ts';
import type { ActiveConversationMode } from '../../shared/conversation-modes.ts';
import { ChatServiceError } from '../conversations/errors.ts';
import {
  projectEditorSchema,
  type ProjectEditorInput,
  type Workspace,
} from '../../shared/contracts/workspaces.ts';

export function createWorkspaceService(
  store: ConversationStore,
  dataDirectory: string,
  canonicalize: (path: string) => Promise<string>,
) {
  let defaultId: string;
  const validate = async (root: string) => {
    try {
      const actual = await canonicalize(root);
      if (actual !== root) throw new Error('workspace-changed');
      return actual;
    } catch {
      throw new ChatServiceError('workspace-invalid', '工作区目录不可用或已经改变');
    }
  };
  const available = (path: string) =>
    validate(path).then(
      () => true,
      () => false,
    );
  const describe = async (workspace: Workspace): Promise<Workspace> => {
    const isAvailable = await available(workspace.root);
    return {
      ...workspace,
      available: isAvailable,
      ...(workspace.folders
        ? {
            folders: await Promise.all(
              workspace.folders.map(async ({ path }) => ({
                path,
                available: path === workspace.root ? isAvailable : await available(path),
              })),
            ),
          }
        : {}),
    };
  };
  return {
    validateDirectory: validate,
    async findProjectByPrimary(root: string) {
      const project = await store.findProjectByPrimary(root);
      return project ? describe(project) : null;
    },
    async initialize() {
      const directory = join(dataDirectory, 'conversation-files');
      await mkdir(directory, { recursive: true });
      const root = await canonicalize(directory);
      // 普通对话目录不属于任何模式，模式参数只用于满足登记接口。
      const workspace = await store.registerWorkspace(
        {
          workspaceId: randomUUID(),
          root,
          kind: 'conversation',
          selected: false,
        },
        'work',
      );
      defaultId = workspace.workspaceId;
    },
    async getSelection(mode: ActiveConversationMode = 'work') {
      const defaultWorkspace = await store.getWorkspace(defaultId);
      if (!defaultWorkspace)
        throw new ChatServiceError('workspace-missing', '普通对话目录尚未准备');
      const recent = await Promise.all((await store.listWorkspaces(mode)).map(describe));
      const archived = await Promise.all((await store.listArchivedWorkspaces(mode)).map(describe));
      return {
        defaultPermissionMode: await store.getDefaultPermission(),
        defaultWorkspace: {
          ...defaultWorkspace,
          available: await validate(defaultWorkspace.root).then(
            () => true,
            () => false,
          ),
        },
        recent,
        archived,
      };
    },
    async register(path: string, mode: ActiveConversationMode = 'work') {
      const root = await canonicalize(path).catch(() => {
        throw new ChatServiceError('workspace-invalid', '所选目录不可用');
      });
      return store.registerWorkspace(
        {
          workspaceId: randomUUID(),
          root,
          kind: 'project',
          selected: true,
        },
        mode,
      );
    },
    async saveProject(draft: ProjectEditorInput, mode: ActiveConversationMode) {
      const input = projectEditorSchema.parse(draft);
      const previous = input.projectId ? await store.getWorkspace(input.projectId) : null;
      const knownPaths = new Set(previous?.folders?.map(({ path }) => path));
      if (!input.folders.includes(input.primary))
        throw new ChatServiceError('project-folders-invalid', '请选择一个主要文件夹');
      await Promise.all(
        input.folders
          .filter((path) => path === input.primary || !knownPaths.has(path))
          .map(validate),
      );
      return describe(
        await store.saveProject(
          {
            ...input,
            workspaceId: input.projectId ?? randomUUID(),
          },
          mode,
        ),
      );
    },
    async resolve(workspaceId?: string, check = true) {
      const workspace = await store.getWorkspace(workspaceId ?? defaultId);
      if (!workspace) throw new ChatServiceError('workspace-missing', '工作区不存在');
      if (check) await validate(workspace.root);
      return workspace;
    },
    async select(workspaceId: string, mode: ActiveConversationMode = 'work') {
      await this.resolve(workspaceId);
      return store.selectWorkspace(workspaceId, mode);
    },
    // 跨模式的白名单判定（例如 Git 仓库根目录）需要全部可见工作区。
    roots: () => store.listWorkspaceRoots(),
    remove: (workspaceId: string, mode: ActiveConversationMode = 'work') =>
      store.removeWorkspace(workspaceId, mode),
    setArchived: (
      input: { workspaceId: string; archived: boolean },
      mode: ActiveConversationMode,
    ) => store.setWorkspaceArchived(input, mode),
    setOrder: (workspaceIds: string[], mode: ActiveConversationMode = 'work') =>
      store.setWorkspaceOrder(workspaceIds, mode),
  };
}
export type WorkspaceService = ReturnType<typeof createWorkspaceService>;
