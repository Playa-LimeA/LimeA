import type {
  CommandRecord,
  ShellCatalogCache,
  ShellDialect,
} from '../../shared/contracts/commands.ts';
import type { PermissionMode } from '../../shared/contracts/workspaces.ts';

export interface CommandStore {
  commandUserAction(
    input: import('../../shared/contracts/command-runtime.ts').CommandRuntimeRequest,
  ): Promise<import('../../shared/contracts/command-runtime.ts').CommandRuntimeSnapshot>;

  detachCommand(input: {
    sessionId: string;
    executionId: string;
    runId?: string;
    requestId: string;
    reason: string;
    actor: 'user' | 'model';
  }): Promise<CommandRecord>;
  commandRunState(input: {
    runId: string;
    waiting?: boolean;
    close?: boolean;
  }): Promise<{ waiting: boolean; pending: boolean; closed: boolean }>;
  addCommandInput(input: { sessionId: string; requestId: string; content: string }): Promise<void>;
  /** Same step retries reread durable observations; callers append them once per step.
   * Never acknowledge on read: a committed reply may be lost before reaching the caller.
   */
  deliverCommandResults(input: {
    runId: string;
    stepId: string;
    beforePartOrdinal?: number;
  }): Promise<{ text: string; beforePartOrdinal: number | null }[]>;
  commandResultHistory(
    runId: string,
  ): Promise<{ text: string; beforePartOrdinal: number | null }[]>;
  commandDependencies(runId: string): Promise<CommandRecord[]>;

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
    originRunId?: string;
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
