import type { ChatMessagePart } from '../../shared/contracts/chat.ts';
import type {
  ChatToolView,
  ReadInput,
  ReadResult,
  ToolStatus,
} from '../../shared/contracts/tools/read.ts';

export const MAX_RUN_TOOL_CALLS = 4;
export const MAX_RUN_MODEL_STEPS = 5;

export interface ToolExecution extends Omit<ChatToolView, 'inputText' | 'result'> {
  runId: string;
  messageId: string;
  result: ReadResult | null;
}
export interface ToolStore {
  beginModelStep(input: { runId: string; stepId: string; ordinal: number }): Promise<void>;
  finishModelStep(stepId: string): Promise<void>;
  beginTool(input: {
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
    input?: ReadInput;
    errorCode?: string;
  }): Promise<ToolExecution>;
  claimTool(executionId: string): Promise<{ claimed: boolean; record: ToolExecution }>;
  finishTool(input: {
    executionId: string;
    status: Extract<ToolStatus, 'succeeded' | 'failed' | 'cancelled'>;
    result?: ReadResult;
    errorCode?: string;
  }): Promise<ToolExecution>;
  getToolExecution(executionId: string): Promise<ToolExecution | null>;
}
