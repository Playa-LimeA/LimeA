import { setTimeout as delay } from 'node:timers/promises';
import type { TeamGroupPluginStore } from '../ports/team-group-plugin-store.ts';
import { randomUUID } from 'node:crypto';
import { BrowserError, isBrowserTool } from '../../shared/contracts/browser.ts';
import { isTeamGroupSessionId } from '../../shared/contracts/team-group-session.ts';
import type {
  ApprovalDecision,
  TeamGroupApprovalScope,
  ToolApproval,
} from '../../shared/contracts/approvals.ts';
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
  store: Pick<ConversationStore, 'createApproval' | 'getApproval' | 'decideApproval'> &
    Partial<Pick<TeamGroupPluginStore, 'isTeamGroupPluginExecutionActive'>>,
  /** 每次等待审批前调用，返回的函数在该次等待结束后调用。 */
  hold?: (runId: string) => Promise<() => Promise<void>>,
) {
  const waiting = new Map<string, () => void>();
  async function waitForGroupDecision(executionId: string, notification: Promise<void>) {
    const stop = new AbortController();
    const watchGrant = async () => {
      while (!stop.signal.aborted) {
        await delay(1000, undefined, { signal: stop.signal, ref: false });
        if (!(await store.isTeamGroupPluginExecutionActive?.(executionId)))
          throw new FileReadError(
            'connection-write-denied',
            '群内工具许可已失效，本次操作未执行。',
          );
      }
    };
    try {
      await Promise.race([notification, watchGrant()]);
    } finally {
      stop.abort();
    }
  }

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
        // 跟随单次等待：一次授权可能弹多张卡，执行阶段也可能补充授权。
        const release = await hold?.(execution.runId);
        try {
          if (approval.sessionId && isTeamGroupSessionId(approval.sessionId))
            await waitForGroupDecision(execution.executionId, notification.promise);
          else await notification.promise;
        } finally {
          await release?.();
        }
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
    async getPendingApproval(approvalId: string, group?: TeamGroupApprovalScope) {
      if (!waiting.has(approvalId)) throw new FileReadError('approval-expired');
      const approval = await confirmToolWrite(() => store.getApproval(approvalId, group));
      if (
        !approval ||
        approval.status !== 'pending' ||
        isTeamGroupSessionId(approval.sessionId) !== Boolean(group)
      )
        throw new FileReadError('approval-expired');
      return approval;
    },
    async decide(input: ApprovalDecision) {
      if (!waiting.has(input.approvalId)) throw new FileReadError('approval-expired');
      const result = await store.decideApproval(input);
      waiting.get(input.approvalId)?.();
      return result;
    },
  };
}
