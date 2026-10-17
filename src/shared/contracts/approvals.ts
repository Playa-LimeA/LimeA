import type { UIMessageChunk } from 'ai';

export type ApprovalRequestChunk = Extract<UIMessageChunk, { type: 'tool-approval-request' }>;
export type ApprovalResponseChunk = Extract<UIMessageChunk, { type: 'tool-approval-response' }>;
export interface ToolApproval {
  request: ApprovalRequestChunk;
  response: ApprovalResponseChunk | null;
  sessionId: string;
  runId: string;
  executionId: string;
  path: string;
  kind?: 'file' | 'command' | 'directory' | 'domain';
  accessMode?: 'read' | 'write';
  inputJson: string;
  status: 'pending' | 'approved' | 'denied' | 'expired';
  createdAt: number;
}
