import type {
  CommandRecord,
  ShellCatalogCache,
  ShellDialect,
} from '../../shared/contracts/commands.ts';
import type { PermissionMode } from '../../shared/contracts/workspaces.ts';

export interface CommandStore {
  prepareCommand(record: CommandRecord): Promise<CommandRecord>;
  saveCommand(input: { record: CommandRecord; expectedRevision: number }): Promise<CommandRecord>;
  promoteCommand(input: {
    executionId: string;
    jobId: string;
    expectedRevision: number;
  }): Promise<CommandRecord>;
  getCommand(input: {
    executionId?: string;
    jobId?: string;
    sessionId: string;
  }): Promise<CommandRecord | null>;
  listCommands(input: {
    sessionId?: string;
    active?: boolean;
    pendingNotifications?: boolean;
  }): Promise<CommandRecord[]>;
  getCommandPreference(): Promise<string>;
  saveCommandPreference(selected: string, dialect?: ShellDialect): Promise<void>;
  getCommandPreferenceDialect(): Promise<ShellDialect | null>;
  getDefaultPermission(): Promise<PermissionMode>;
  saveDefaultPermission(mode: PermissionMode): Promise<void>;
  getShellCatalog(): Promise<ShellCatalogCache | null>;
  saveShellCatalog(catalog: ShellCatalogCache): Promise<void>;
  listRunFileGrants(runId: string): Promise<string[]>;
  listRunScopes(runId: string): Promise<
    {
      path: string;
      kind: 'file' | 'directory' | 'domain' | 'browser';
      accessMode: 'read' | 'write';
    }[]
  >;
  recoverCommands(): Promise<CommandRecord[]>;
  suppressCommandNotifications(originRunId: string): Promise<void>;
  bindCommandNotification(input: { executionIds: string[]; runId: string }): Promise<void>;
  listCommandLogsForCleanup(before: number): Promise<CommandRecord[]>;
  clearCommandLogs(executionId: string): Promise<void>;
}
