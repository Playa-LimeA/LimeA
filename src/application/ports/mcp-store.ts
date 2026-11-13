import type {
  McpServer,
  McpBinding,
  McpBindingWrite,
  McpSnapshot,
  McpCall,
  McpCallState,
  McpResult,
} from '../../shared/contracts/mcp.ts';

export interface McpStore {
  listMcpServers(): Promise<McpServer[]>;
  saveMcpServer(input: { server: McpServer; expectedRevision: number }): Promise<void>;
  publishMcpCatalog(input: {
    serverId: string;
    expectedRevision: number;
    generation: string;
    tools: McpServer['tools'];
  }): Promise<McpServer>;
  disconnectMcpServer(input: { serverId: string; generation: string }): Promise<void>;
  listMcpBindings(): Promise<McpBinding[]>;
  saveMcpBinding(input: McpBindingWrite): Promise<void>;
  beginMcpCall(input: {
    executionId: string;
    runId: string;
    snapshot: McpSnapshot;
  }): Promise<boolean>;
  finishMcpCall(input: {
    executionId: string;
    generation: string;
    status: 'responded' | 'not-sent' | 'failed' | 'unknown';
    result?: McpResult;
    error?: string;
  }): Promise<void>;
  getMcpCallStatus(executionId: string): Promise<McpCallState | null>;
  listMcpUnresolved(): Promise<McpCall[]>;
  resolveMcpCall(input: {
    executionId: string;
    expectedRevision: number;
    conclusion: 'applied' | 'not-applied';
    note: string;
  }): Promise<void>;
  settleMcpCalls(runId?: string): Promise<void>;
}
export type SyncMcpStore = {
  [K in keyof McpStore]: (...args: Parameters<McpStore[K]>) => Awaited<ReturnType<McpStore[K]>>;
};
