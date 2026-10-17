import type { CommandRecord } from '../../shared/contracts/commands.ts';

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
  saveCommandPreference(selected: string): Promise<void>;
  listRunFileGrants(runId: string): Promise<string[]>;
  listRunScopes(
    runId: string,
  ): Promise<
    { path: string; kind: 'file' | 'directory' | 'domain'; accessMode: 'read' | 'write' }[]
  >;
  recoverCommands(): Promise<CommandRecord[]>;
  suppressCommandNotifications(originRunId: string): Promise<void>;
  bindCommandNotification(input: { executionIds: string[]; runId: string }): Promise<void>;
  listCommandLogsForCleanup(before: number): Promise<CommandRecord[]>;
  clearCommandLogs(executionId: string): Promise<void>;
}
