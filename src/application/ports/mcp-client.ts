import type { McpDefinition, McpResult, McpSnapshot } from '../../shared/contracts/mcp.ts';
export interface McpClient {
  discover(signal: AbortSignal): Promise<McpDefinition[]>;
  validate(tool: McpDefinition, input: unknown): void;
  call(
    tool: McpDefinition,
    input: Record<string, unknown>,
    snapshot: McpSnapshot,
    signal: AbortSignal,
    timeoutMs: number,
  ): Promise<McpResult>;
  close(): Promise<void>;
}
export type McpClientFactory = (options: {
  serverId: string;
  url: string;
  headers: Record<string, string>;
  signal: AbortSignal;
  onClose(): void;
  onToolsChanged(): void;
}) => Promise<McpClient>;
