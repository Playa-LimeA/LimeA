import type { UIMessageChunk } from 'ai';
import type { ToolName } from './tools/tool.ts';

export type ApprovalRequestChunk = Extract<UIMessageChunk, { type: 'tool-approval-request' }>;
export type ApprovalResponseChunk = Extract<UIMessageChunk, { type: 'tool-approval-response' }>;
export interface ToolApproval {
  actorName?: string;
  /** sandbox-block：命令被沙箱拦截后，按命令文本推断的目录补充授权。 */
  origin?: 'sandbox-block';
  request: ApprovalRequestChunk;
  response: ApprovalResponseChunk | null;
  sessionId: string;
  runId: string;
  executionId: string;
  path: string;
  toolName?: ToolName;
  kind?:
    | 'file'
    | 'command'
    | 'directory'
    | 'domain'
    | 'browser'
    | 'knowledge-base'
    | 'connection-write'
    | 'mcp-tool';
  accessMode?: 'read' | 'write';
  inputJson: string;
  status: 'pending' | 'approved' | 'denied' | 'expired';
  createdAt: number;
}

export interface ApprovalCardMount {
  approvalId: string;
  sessionId: string;
  visible: boolean;
  bounds: { x: number; y: number; width: number; height: number };
  dark: boolean;
  accent: string;
  language: 'zh-CN' | 'en-US';
}
