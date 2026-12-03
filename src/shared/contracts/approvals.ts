import { z } from 'zod';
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

export const teamGroupApprovalScopeSchema = z.strictObject({
  roomId: z.string().startsWith('room:').max(128),
  batchId: z.string().uuid(),
  characterId: z.string().min(1).max(192),
  replyId: z.string().uuid(),
  attempt: z.number().int().positive(),
  generation: z.number().int().positive(),
  runId: z.string().min(1).max(192),
  executionId: z.string().min(1).max(192),
});

export type TeamGroupApprovalScope = z.infer<typeof teamGroupApprovalScopeSchema>;
export interface TeamGroupPendingApproval {
  approvalId: string;
  sessionId: string;
  group: TeamGroupApprovalScope;
}

export interface ApprovalDecision {
  approvalId: string;
  approved: boolean;
  group?: TeamGroupApprovalScope;
}

export interface ApprovalCardMount {
  group?: TeamGroupApprovalScope | undefined;
  approvalId: string;
  sessionId: string;
  visible: boolean;
  bounds: { x: number; y: number; width: number; height: number };
  dark: boolean;
  accent: string;
  language: 'zh-CN' | 'en-US';
}
