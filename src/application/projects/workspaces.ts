import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { ConversationStore } from '../ports/conversation-store.ts';
import { ChatServiceError } from '../conversations/errors.ts';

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
  return {
    async initialize() {
      const directory = join(dataDirectory, 'conversation-files');
      await mkdir(directory, { recursive: true });
      const root = await canonicalize(directory);
      const workspace = await store.registerWorkspace({
        workspaceId: randomUUID(),
        root,
        kind: 'conversation',
        selected: false,
      });
      defaultId = workspace.workspaceId;
    },
    async getSelection() {
      const defaultWorkspace = await store.getWorkspace(defaultId);
      if (!defaultWorkspace)
        throw new ChatServiceError('workspace-missing', '普通对话目录尚未准备');
      const recent = await Promise.all(
        (await store.listWorkspaces()).map(async (workspace) => ({
          ...workspace,
          available: await validate(workspace.root).then(
            () => true,
            () => false,
          ),
        })),
      );
      const archived = await Promise.all(
        (await store.listArchivedWorkspaces()).map(async (workspace) => ({
          ...workspace,
          available: await validate(workspace.root).then(
            () => true,
            () => false,
          ),
        })),
      );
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
    async register(path: string) {
      const root = await canonicalize(path).catch(() => {
        throw new ChatServiceError('workspace-invalid', '所选目录不可用');
      });
      return store.registerWorkspace({
        workspaceId: randomUUID(),
        root,
        kind: 'project',
        selected: true,
      });
    },
    async resolve(workspaceId?: string, check = true) {
      const workspace = await store.getWorkspace(workspaceId ?? defaultId);
      if (!workspace) throw new ChatServiceError('workspace-missing', '工作区不存在');
      if (check) await validate(workspace.root);
      return workspace;
    },
    async select(workspaceId: string) {
      await this.resolve(workspaceId);
      return store.selectWorkspace(workspaceId);
    },
    remove: (workspaceId: string) => store.removeWorkspace(workspaceId),
    setArchived: (input: { workspaceId: string; archived: boolean }) =>
      store.setWorkspaceArchived(input),
    setOrder: (workspaceIds: string[]) => store.setWorkspaceOrder(workspaceIds),
  };
}
export type WorkspaceService = ReturnType<typeof createWorkspaceService>;
