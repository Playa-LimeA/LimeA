import { randomUUID } from 'node:crypto';
import type { ConversationStore } from '../ports/conversation-store.ts';
import type { RunRecord } from '../../harness/ports/run-store.ts';
import type { ToolExecution } from '../../harness/ports/tool-store.ts';
import { FileReadError, type FileReadScope } from '../../harness/ports/file-reader.ts';
import { resolveWorkspaceFile } from '../../infrastructure/filesystem/workspace-path.ts';
import { confirmToolWrite } from '../../harness/tools/dispatcher.ts';

export function createToolPermissions(store: ConversationStore) {
  const waiting = new Map<string, () => void>();
  const grants = new Map<string, Set<string>>();
  return {
    async authorize(
      run: RunRecord,
      execution: ToolExecution,
      signal: AbortSignal,
      onPending: () => Promise<void>,
    ): Promise<FileReadScope> {
      const base = { workspaceRoot: run.workspaceRoot!, signal };
      if (!execution.input) throw new FileReadError('read-invalid-input');
      let automatic = run.permissionMode === 'full';
      let path: string;
      if (automatic)
        path = await resolveWorkspaceFile(base.workspaceRoot, execution.input.file_path, {
          fullAccess: true,
        });
      else {
        try {
          path = await resolveWorkspaceFile(base.workspaceRoot, execution.input.file_path);
          automatic = true;
        } catch (error) {
          if (!(error instanceof FileReadError) || error.code !== 'read-path-denied') throw error;
          path = await resolveWorkspaceFile(base.workspaceRoot, execution.input.file_path, {
            fullAccess: true,
          });
          automatic = grants.get(run.runId)?.has(path) ?? false;
        }
      }
      if (signal.aborted) throw new FileReadError('read-cancelled');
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
          }),
        );
        if (approval.status === 'pending' && !signal.aborted) {
          await onPending();
          await notification.promise;
        }
        if (signal.aborted) throw new FileReadError('read-cancelled');
        const saved = await confirmToolWrite(() => store.getApproval(approval.request.approvalId));
        if (
          saved?.status !== 'approved' ||
          saved.path !== path ||
          saved.inputJson !== JSON.stringify(execution.input)
        )
          throw new FileReadError('read-approval-denied');
        const allowed = grants.get(run.runId) ?? new Set<string>();
        allowed.add(path);
        grants.set(run.runId, allowed);
        return {
          ...base,
          approvedFile: path,
          ...(run.permissionMode === 'full'
            ? { fullAccess: true }
            : { allowedFiles: [...allowed] }),
        };
      } finally {
        waiting.delete(approvalId);
        signal.removeEventListener('abort', abort);
      }
    },
    async decide(input: { approvalId: string; approved: boolean }) {
      // 没有当前活跃句柄的遗留请求不具备继续执行能力。
      if (!waiting.has(input.approvalId)) throw new FileReadError('approval-expired');
      const approval = await store.decideApproval(input);
      waiting.get(input.approvalId)?.();
      return approval;
    },
    release(runId: string) {
      grants.delete(runId);
    },
  };
}
