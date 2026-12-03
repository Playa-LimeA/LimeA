import type {
  ApprovalDecision,
  TeamGroupApprovalScope,
  ToolApproval,
} from '../../shared/contracts/approvals.ts';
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
  getApproval(approvalId: string, group?: TeamGroupApprovalScope): Promise<ToolApproval | null>;
  listApprovals(sessionId: string): Promise<ToolApproval[]>;
  decideApproval(input: ApprovalDecision): Promise<ToolApproval>;
}
