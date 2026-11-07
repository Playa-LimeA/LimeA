import type { ToolApproval } from '../../shared/contracts/approvals.ts';

type Decision = { approvalId: string; approved: boolean };

/** Obtain the actual pending record from the backend; never trust renderer-supplied descriptions. */
export async function confirmConnectionWriteApproval(
  input: Decision,
  lookup: (approvalId: string) => Promise<ToolApproval>,
  confirm: (record: ToolApproval) => Promise<boolean>,
  revalidate: () => void,
  decide: (input: Decision) => Promise<ToolApproval>,
): Promise<ToolApproval> {
  if (!input.approvalId || input.approvalId.length > 192 || typeof input.approved !== 'boolean')
    throw new Error('approval-invalid');
  if (!input.approved) return decide(input);
  const record = await lookup(input.approvalId);
  revalidate();
  if (record.status !== 'pending' || record.request.approvalId !== input.approvalId)
    throw new Error('approval-expired');
  if (record.kind === 'connection-write') {
    if (!(await confirm(record))) throw new Error('approval-cancelled');
    revalidate();
    const latest = await lookup(input.approvalId);
    revalidate();
    if (
      latest.status !== 'pending' ||
      latest.request.approvalId !== record.request.approvalId ||
      latest.kind !== record.kind ||
      latest.runId !== record.runId ||
      latest.executionId !== record.executionId ||
      latest.path !== record.path ||
      latest.inputJson !== record.inputJson
    )
      throw new Error('approval-expired');
  }
  return decide(input);
}
