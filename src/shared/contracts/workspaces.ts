import { z } from 'zod';

export const RECENT_WORKSPACE_LIMIT = 10;
export const permissionModeSchema = z.enum(['request', 'auto', 'full']);
export type PermissionMode = z.infer<typeof permissionModeSchema>;
export const projectNameSchema = z.string().trim().min(1).max(120);
export const projectPathSchema = z.string().min(1).max(4096);
export const projectRevisionSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export const projectEditorSchema = z
  .object({
    projectId: z.string().min(1).max(128).optional(),
    revision: projectRevisionSchema.optional(),
    restore: z.literal(true).optional(),
    name: projectNameSchema,
    primary: projectPathSchema,
    folders: z.array(projectPathSchema).min(1),
  })
  .strict()
  .refine((input) => input.folders.includes(input.primary), {
    path: ['primary'],
    message: '请选择一个主要文件夹',
  });
export type ProjectEditorInput = z.infer<typeof projectEditorSchema>;
export type ProjectEditorSaveResult = { status: 'saved' | 'existing'; workspace: Workspace };
export const projectBindingSchema = z
  .object({
    root: projectPathSchema,
    revision: projectRevisionSchema,
  })
  .strict();
export type ProjectBinding = z.infer<typeof projectBindingSchema>;

export function workspaceName(workspace: Pick<Workspace, 'root' | 'name'>): string {
  return workspace.name ?? workspace.root.split(/[\\/]/).filter(Boolean).at(-1) ?? workspace.root;
}

export interface Workspace {
  workspaceId: string;
  root: string;
  kind: 'project' | 'conversation';
  lastSelectedAt: number;
  visible: boolean;
  sortOrder?: number;
  archivedAt?: number | null;
  available?: boolean;
  name?: string;
  revision?: number;
  folders?: { path: string; available?: boolean }[];
}
export interface WorkspaceSelection {
  defaultPermissionMode?: PermissionMode;
  defaultWorkspace: Workspace;
  recent: Workspace[];
  archived: Workspace[];
}
export interface SandboxState {
  status: 'checking' | 'installing' | 'ready' | 'unavailable';
  platform: string;
  backend?: 'mxc' | 'windows-acl';
  errorCode?: string;
}
