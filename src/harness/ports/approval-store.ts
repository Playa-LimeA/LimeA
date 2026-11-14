import type { ToolApproval } from '../../shared/contracts/approvals.ts';
export interface ApprovalStore {
  createApproval(input: {
    approvalId: string;
    executionId: string;
    path: string;
    inputJson: string;
    automatic: boolean;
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
    origin?: 'sandbox-block';
  }): Promise<ToolApproval>;
  getApproval(approvalId: string): Promise<ToolApproval | null>;
  listApprovals(sessionId: string): Promise<ToolApproval[]>;
  decideApproval(input: { approvalId: string; approved: boolean }): Promise<ToolApproval>;
}
