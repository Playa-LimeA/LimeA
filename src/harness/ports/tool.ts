import type { FlexibleSchema } from 'ai';
import type { ReadResult } from '../../shared/contracts/tools/read.ts';

export interface ToolDefinition {
  name: 'Read';
  description: string;
  inputSchema: FlexibleSchema<unknown>;
  execute(
    input: unknown,
    scope: { workspaceRoot: string; signal: AbortSignal },
  ): Promise<ReadResult>;
}
