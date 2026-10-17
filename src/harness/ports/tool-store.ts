import type { ChatMessagePart } from '../../shared/contracts/chat.ts';
import type { ChatToolView, ToolStatus } from '../../shared/contracts/tools/read.ts';
import type { ToolName, ToolInput, ToolResult } from '../../shared/contracts/tools/tool.ts';
import type { PermissionMode } from '../../shared/contracts/workspaces.ts';
import type { ShellSnapshot } from '../../shared/contracts/commands.ts';
import type { ReadResult } from '../../shared/contracts/tools/read.ts';

export interface ToolExecutionPolicy {
  executionId: string;
  permissionMode: PermissionMode;
  shellSnapshot?: ShellSnapshot | undefined;
}

export const MAX_RUN_TOOL_CALLS = 24;
export const MAX_RUN_MODEL_STEPS = 25;

export interface ToolExecution extends Omit<ChatToolView, 'inputText' | 'result'> {
  runId: string;
  messageId: string;
  result: ToolResult | null;
}
export interface ToolStore {
  captureToolPolicy(input: ToolExecutionPolicy): Promise<ToolExecutionPolicy | null>;
  beginModelStep(input: { runId: string; stepId: string; ordinal: number }): Promise<void>;
  finishModelStep(stepId: string): Promise<void>;
  beginTool(input: {
    name?: ToolName;
    executionId: string;
    runId: string;
    stepId: string;
    callId: string;
    messageId: string;
    partId: string;
    ordinal: number;
    revision: number;
    parts: ChatMessagePart[];
  }): Promise<ToolExecution>;
  queueTool(input: {
    executionId: string;
    input?: ToolInput;
    errorCode?: string;
  }): Promise<ToolExecution>;
  claimTool(executionId: string): Promise<{ claimed: boolean; record: ToolExecution }>;
  finishTool(input: {
    executionId: string;
    status: Extract<ToolStatus, 'succeeded' | 'failed' | 'cancelled'>;
    result?: ToolResult;
    errorMessage?: string;
    errorCode?: string;
  }): Promise<ToolExecution>;
  getToolExecution(executionId: string): Promise<ToolExecution | null>;
  getLatestReadSnapshot(input: { sessionId: string; filePath: string }): Promise<ReadResult | null>;
}
