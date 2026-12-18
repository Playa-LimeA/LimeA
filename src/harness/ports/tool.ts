import type { FlexibleSchema, ModelMessage } from 'ai';
import type { ToolName, ToolResult } from '../../shared/contracts/tools/tool.ts';
import type { FileSearchScope } from './file-search.ts';
import type { CommandScope } from '../../shared/contracts/commands.ts';
import type { LatestReadSnapshot } from '../../shared/contracts/tools/read.ts';
import type { ToolPromptLanguage } from '../../shared/contracts/tools/tool-prompt-language.ts';

export interface ToolScope
  extends FileSearchScope, Partial<Omit<CommandScope, 'signal' | 'workspaceRoot'>> {
  conversationMode?: import('../../shared/conversation-modes.ts').ConversationMode;
  onStateChanged?: () => Promise<void>;
  searchPlan?: import('../../shared/contracts/web-search.ts').SearchPlan;
  searchLanguage?: string;
  latestReadSnapshot?: LatestReadSnapshot | null;
  approvedWebOrigin?: string;
  imageOutputTarget?: import('../../shared/contracts/image-generation.ts').ImageOutputTarget;
  browserOrigins?: string[];
  browserInteractive?: boolean;
  /** Canonical source path admitted for this knowledge import operation. */
  knowledgeApprovedPath?: string;
  /** Remaining library/private-history bytes for this call, after current step input/results. */
  knowledgeBudgetBytes?: number;
  /** 本轮产出的助手消息；文件改动快照按消息与步骤归属。 */
  messageId?: string;
  stepId?: string;
  privateModel?: import('@limea/plugin-api').PluginPrivateModel;
  /** Live host-side authorization carried to a Team connector tool and its requests. */
  pluginAccessAllowed?: () => boolean;
}

export interface ToolDefinition {
  name: ToolName;
  /** Immutable host-owned context; never exposed to models or plugins. */
  authorizationContext?: unknown;
  generationAuthorization?: { origin: string; revision: number };
  effectSource?: string;
  projectModelMessages?:
    ((messages: readonly ModelMessage[]) => readonly ModelMessage[]) | undefined;
  description: string;
  /** Trusted host policy: confirm persisted write facts when execution fails. */
  requiresWriteOutcomeConfirmation?: boolean;
  descriptionByLanguage?: Partial<Record<ToolPromptLanguage, string>>;
  inputSchema: FlexibleSchema<unknown>;
  inputSchemaByLanguage?: Partial<Record<ToolPromptLanguage, FlexibleSchema<unknown>>>;
  execute(input: unknown, scope: ToolScope): Promise<ToolResult>;
}
