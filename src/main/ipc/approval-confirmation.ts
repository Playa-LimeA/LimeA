import type { ToolApproval } from '../../shared/contracts/approvals.ts';

/** Bind a trusted click to precisely the pending request that the card displayed. */
export function assertSamePendingApproval(displayed: ToolApproval, current: ToolApproval) {
  if (
    current.status !== 'pending' ||
    displayed.status !== 'pending' ||
    !['connection-write', 'mcp-tool'].includes(current.kind ?? '') ||
    current.kind !== displayed.kind ||
    current.request.approvalId !== displayed.request.approvalId ||
    current.request.toolCallId !== displayed.request.toolCallId ||
    current.toolName !== displayed.toolName ||
    current.accessMode !== displayed.accessMode ||
    current.executionId !== displayed.executionId ||
    current.sessionId !== displayed.sessionId ||
    current.runId !== displayed.runId ||
    current.inputJson !== displayed.inputJson ||
    current.path !== displayed.path
  )
    throw new Error('approval-expired');
}
