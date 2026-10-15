import type { ToolApproval } from '../../shared/contracts/approvals.ts';
export interface ApprovalStore {
  createApproval(input: {
    approvalId: string;
    executionId: string;
    path: string;
    inputJson: string;
    automatic: boolean;
  }): Promise<ToolApproval>;
  getApproval(approvalId: string): Promise<ToolApproval | null>;
  listApprovals(sessionId: string): Promise<ToolApproval[]>;
  decideApproval(input: { approvalId: string; approved: boolean }): Promise<ToolApproval>;
}
