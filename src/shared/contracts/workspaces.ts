import { z } from 'zod';

export const RECENT_WORKSPACE_LIMIT = 10;
export const permissionModeSchema = z.enum(['request', 'auto', 'full']);
export type PermissionMode = z.infer<typeof permissionModeSchema>;
export interface Workspace {
  workspaceId: string;
  root: string;
  kind: 'project' | 'conversation';
  lastSelectedAt: number;
  visible: boolean;
  sortOrder?: number;
  archivedAt?: number | null;
  available?: boolean;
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
  errorCode?: string;
}
