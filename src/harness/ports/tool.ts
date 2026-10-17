import type { FlexibleSchema } from 'ai';
import type { ToolName, ToolResult } from '../../shared/contracts/tools/tool.ts';
import type { FileReadScope } from './file-reader.ts';
import type { CommandScope } from '../../shared/contracts/commands.ts';

export interface ToolScope
  extends FileReadScope, Partial<Omit<CommandScope, 'signal' | 'workspaceRoot'>> {}

export interface ToolDefinition {
  name: ToolName;
  description: string;
  inputSchema: FlexibleSchema<unknown>;
  execute(input: unknown, scope: ToolScope): Promise<ToolResult>;
}
