import type { ToolApproval } from '../../shared/contracts/approvals.ts';

/** Bind a trusted click to precisely the pending request that the card displayed. */
export function assertSamePendingApproval(displayed: ToolApproval, current: ToolApproval) {
  if (
    current.status !== 'pending' ||
    displayed.status !== 'pending' ||
    current.kind !== 'connection-write' ||
    current.kind !== displayed.kind ||
    current.request.approvalId !== displayed.request.approvalId ||
    current.executionId !== displayed.executionId ||
    current.sessionId !== displayed.sessionId ||
    current.runId !== displayed.runId ||
    current.inputJson !== displayed.inputJson ||
    current.path !== displayed.path
  )
    throw new Error('approval-expired');
}
