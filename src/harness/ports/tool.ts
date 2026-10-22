import type { FlexibleSchema } from 'ai';
import type { ToolName, ToolResult } from '../../shared/contracts/tools/tool.ts';
import type { FileSearchScope } from './file-search.ts';
import type { CommandScope } from '../../shared/contracts/commands.ts';
import type { ReadResult } from '../../shared/contracts/tools/read.ts';
import type { ToolPromptLanguage } from '../../shared/contracts/tools/tool-prompt-language.ts';

export interface ToolScope
  extends FileSearchScope, Partial<Omit<CommandScope, 'signal' | 'workspaceRoot'>> {
  onStateChanged?: () => Promise<void>;
  searchPlan?: import('../../shared/contracts/web-search.ts').SearchPlan;
  searchLanguage?: string;
  latestReadSnapshot?: ReadResult | null;
  approvedWebOrigin?: string;
}

export interface ToolDefinition {
  name: ToolName;
  description: string;
  descriptionByLanguage?: Partial<Record<ToolPromptLanguage, string>>;
  inputSchema: FlexibleSchema<unknown>;
  inputSchemaByLanguage?: Partial<Record<ToolPromptLanguage, FlexibleSchema<unknown>>>;
  execute(input: unknown, scope: ToolScope): Promise<ToolResult>;
}
