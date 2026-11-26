import { randomUUID } from 'node:crypto';
import { BrowserError, isBrowserTool } from '../../shared/contracts/browser.ts';
import type { ToolApproval } from '../../shared/contracts/approvals.ts';
import type { ToolExecution } from '../../harness/ports/tool-store.ts';
import { confirmToolWrite } from '../../harness/tools/dispatcher.ts';
import { FileReadError } from '../../harness/ports/file-reader.ts';
import type { ConversationStore } from '../ports/conversation-store.ts';

export interface ApprovalTarget {
  path: string;
  automatic: boolean;
  kind: NonNullable<ToolApproval['kind']>;
  accessMode?: 'read' | 'write';
  origin?: ToolApproval['origin'];
}
export type ApproveTarget = (target: ApprovalTarget) => Promise<void>;

function checkApprovalCancellation(
  name: ToolExecution['name'],
  signal: AbortSignal,
  accessMode: 'read' | 'write',
) {
  if (signal.aborted && isBrowserTool(name)) throw new BrowserError('browser-approval-cancelled');
  if (signal.aborted)
    throw new FileReadError(
      name === 'WebFetch'
        ? 'web-fetch-cancelled'
        : name === 'Glob' || name === 'Grep' || name === 'WebSearch'
          ? 'search-cancelled'
          : accessMode === 'write'
            ? 'file-write-cancelled'
            : 'read-cancelled',
    );
}

export function createToolApprovals(
  store: Pick<ConversationStore, 'createApproval' | 'getApproval' | 'decideApproval'>,
) {
  const waiting = new Map<string, () => void>();
  async function approve(
    execution: ToolExecution,
    signal: AbortSignal,
    onPending: () => Promise<void>,
    { path, automatic, kind, accessMode = 'read', origin }: ApprovalTarget,
  ) {
    checkApprovalCancellation(execution.name, signal, accessMode);
    const approvalId = randomUUID();
    const notification = Promise.withResolvers<void>();
    waiting.set(approvalId, notification.resolve);
    const abort = () => notification.resolve();
    signal.addEventListener('abort', abort, { once: true });
    try {
      const approval = await confirmToolWrite(() =>
        store.createApproval({
          approvalId,
          executionId: execution.executionId,
          path,
          inputJson: JSON.stringify(execution.input),
          automatic,
          kind,
          accessMode,
          ...(origin ? { origin } : {}),
        }),
      );
      if (approval.status === 'pending' && !signal.aborted) {
        await onPending();
        await notification.promise;
      }
      checkApprovalCancellation(execution.name, signal, accessMode);
      const saved = await confirmToolWrite(() => store.getApproval(approval.request.approvalId));
      if (
        saved?.status !== 'approved' ||
        saved.path !== path ||
        saved.inputJson !== JSON.stringify(execution.input)
      ) {
        if (kind === 'connection-write')
          throw new FileReadError(
            'connection-write-denied',
            '本次插件操作未获批准，不要更换工具重试同一操作。',
          );
        if (isBrowserTool(execution.name)) throw new BrowserError('browser-approval-denied');
        throw new FileReadError(
          execution.name === 'WebFetch'
            ? 'web-fetch-approval-denied'
            : execution.name === 'Glob' ||
                execution.name === 'Grep' ||
                execution.name === 'WebSearch'
              ? 'search-approval-denied'
              : accessMode === 'write'
                ? 'file-write-approval-denied'
                : 'read-approval-denied',
        );
      }
    } finally {
      waiting.delete(approvalId);
      signal.removeEventListener('abort', abort);
    }
  }
  return {
    approve,
    async getPendingApproval(approvalId: string) {
      if (!waiting.has(approvalId)) throw new FileReadError('approval-expired');
      const approval = await confirmToolWrite(() => store.getApproval(approvalId));
      if (!approval || approval.status !== 'pending') throw new FileReadError('approval-expired');
      return approval;
    },
    async decide(input: { approvalId: string; approved: boolean }) {
      if (!waiting.has(input.approvalId)) throw new FileReadError('approval-expired');
      const result = await store.decideApproval(input);
      waiting.get(input.approvalId)?.();
      return result;
    },
  };
}
