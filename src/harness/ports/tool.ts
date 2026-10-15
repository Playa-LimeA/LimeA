import type { FlexibleSchema } from 'ai';
import type { ReadResult } from '../../shared/contracts/tools/read.ts';
import type { FileReadScope } from './file-reader.ts';

export interface ToolDefinition {
  name: 'Read';
  description: string;
  inputSchema: FlexibleSchema<unknown>;
  execute(input: unknown, scope: FileReadScope): Promise<ReadResult>;
}
