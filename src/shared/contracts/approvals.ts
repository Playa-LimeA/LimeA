import type { UIMessageChunk } from 'ai';
import type { ToolName } from './tools/tool.ts';

export type ApprovalRequestChunk = Extract<UIMessageChunk, { type: 'tool-approval-request' }>;
export type ApprovalResponseChunk = Extract<UIMessageChunk, { type: 'tool-approval-response' }>;
export interface ToolApproval {
  actorName?: string;
  request: ApprovalRequestChunk;
  response: ApprovalResponseChunk | null;
  sessionId: string;
  runId: string;
  executionId: string;
  path: string;
  toolName?: ToolName;
  kind?:
    'file' | 'command' | 'directory' | 'domain' | 'browser' | 'knowledge-base' | 'connection-write';
  accessMode?: 'read' | 'write';
  inputJson: string;
  status: 'pending' | 'approved' | 'denied' | 'expired';
  createdAt: number;
}
