import { randomUUID } from 'node:crypto';
import { realpath, stat } from 'node:fs/promises';
import { resolve, relative, isAbsolute } from 'node:path';
import type { ConversationStore } from '../ports/conversation-store.ts';
import type { RunRecord } from '../../harness/ports/run-store.ts';
import type { ToolExecution } from '../../harness/ports/tool-store.ts';
import type { ToolScope } from '../../harness/ports/tool.ts';
import type { ToolApproval } from '../../shared/contracts/approvals.ts';
import { CommandError, shellInputSchema } from '../../shared/contracts/commands.ts';
import { FileReadError } from '../../harness/ports/file-reader.ts';
import { resolveWorkspaceFile } from '../../infrastructure/filesystem/workspace-path.ts';
import { confirmToolWrite } from '../../harness/tools/dispatcher.ts';

export function createToolPermissions(
  store: ConversationStore,
  assertCommandMode?: (mode: 'request' | 'auto' | 'full') => void,
) {
  const waiting = new Map<string, () => void>();
  const grants = new Map<string, Set<string>>();
  const inside = (root: string, path: string) => {
    const child = relative(root, path);
    return (
      child === '' ||
      (!isAbsolute(child) &&
        child !== '..' &&
        !child.startsWith('..\\') &&
        !child.startsWith('../'))
    );
  };
  async function approve(
    execution: ToolExecution,
    signal: AbortSignal,
    onPending: () => Promise<void>,
    path: string,
    automatic: boolean,
    kind: NonNullable<ToolApproval['kind']> = 'file',
    accessMode: 'read' | 'write' = 'read',
  ) {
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
          kind,
          accessMode,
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
    } finally {
      waiting.delete(approvalId);
      signal.removeEventListener('abort', abort);
    }
  }
  return {
    async authorize(
      run: RunRecord,
      execution: ToolExecution,
      signal: AbortSignal,
      onPending: () => Promise<void>,
    ): Promise<ToolScope> {
      const base = { workspaceRoot: run.workspaceRoot!, signal };
      if (!execution.input) throw new FileReadError('read-invalid-input');
      if (execution.name === 'job') return base;
      if (execution.name === 'shell') {
        assertCommandMode?.(run.permissionMode ?? 'request');
        const input = shellInputSchema.parse(execution.input);
        if (
          input.shell &&
          input.shell !== 'auto' &&
          run.shellSnapshot &&
          input.shell !== run.shellSnapshot.dialect
        )
          throw new CommandError(
            'SHELL_SELECTION_MISMATCH',
            `本轮已选择 ${run.shellSnapshot.name}（${run.shellSnapshot.dialect}），不能改用 ${input.shell}；请按所选命令行编写命令并省略 shell 参数`,
          );
        const root = await realpath(base.workspaceRoot);
        const cwd = await realpath(resolve(root, input.cwd ?? '.'));
        if (!(await stat(cwd)).isDirectory())
          throw new CommandError('INVALID_CWD', '命令工作目录必须存在且为目录');
        const scopes = await store.listRunScopes(run.runId);
        const full = run.permissionMode === 'full';
        const directories = [
          ...(input.access?.directories ?? []),
          ...(!inside(root, cwd) ? [{ path: cwd, mode: 'write' as const }] : []),
        ];
        for (const entry of directories) {
          const path = await realpath(resolve(root, entry.path));
          if (!(await stat(path)).isDirectory())
            throw new CommandError('INVALID_SCOPE', '额外授权必须指向现有目录');
          if (
            !full &&
            !inside(root, path) &&
            !scopes.some(
              (s) =>
                s.kind === 'directory' &&
                inside(s.path, path) &&
                (s.accessMode === 'write' || entry.mode === 'read'),
            )
          ) {
            await approve(execution, signal, onPending, path, false, 'directory', entry.mode);
            scopes.push({ path, kind: 'directory', accessMode: entry.mode });
          }
        }
        for (const domain of input.access?.domains ?? []) {
          if (!full && !scopes.some((s) => s.kind === 'domain' && s.path === domain)) {
            await approve(execution, signal, onPending, domain, false, 'domain');
            scopes.push({ path: domain, kind: 'domain', accessMode: 'read' });
          }
        }
        const hasTemporaryGrants = !full && scopes.length > 0;
        if (input.run_in_background && hasTemporaryGrants)
          throw new CommandError(
            'BACKGROUND_SCOPE_UNSUPPORTED',
            '本次运行存在临时目录或网络授权，请以前台方式执行；后台任务不能延长临时授权',
          );
        await approve(
          execution,
          signal,
          onPending,
          cwd,
          run.permissionMode !== 'request',
          'command',
        );
        return {
          ...base,
          hasTemporaryGrants,
          readPaths: scopes.filter((s) => s.kind !== 'domain').map((s) => s.path),
          writePaths: scopes
            .filter((s) => s.kind === 'directory' && s.accessMode === 'write')
            .map((s) => s.path),
          domains: scopes.filter((s) => s.kind === 'domain').map((s) => s.path),
        };
      }
      if (!('file_path' in execution.input)) throw new FileReadError('read-invalid-input');
      let automatic = run.permissionMode === 'full';
      let path: string;
      if (automatic)
        path = await resolveWorkspaceFile(base.workspaceRoot, execution.input.file_path, {
          fullAccess: true,
        });
      else
        try {
          path = await resolveWorkspaceFile(base.workspaceRoot, execution.input.file_path);
          automatic = true;
        } catch (error) {
          if (!(error instanceof FileReadError) || error.code !== 'read-path-denied') throw error;
          path = await resolveWorkspaceFile(base.workspaceRoot, execution.input.file_path, {
            fullAccess: true,
          });
          const scopes = await store.listRunScopes(run.runId);
          automatic =
            (grants.get(run.runId)?.has(path) ?? false) ||
            scopes.some((scope) => scope.kind === 'directory' && inside(scope.path, path));
        }
      await approve(execution, signal, onPending, path, automatic);
      const allowed = grants.get(run.runId) ?? new Set<string>();
      allowed.add(path);
      grants.set(run.runId, allowed);
      return {
        ...base,
        approvedFile: path,
        ...(run.permissionMode === 'full' ? { fullAccess: true } : { allowedFiles: [...allowed] }),
      };
    },
    async decide(input: { approvalId: string; approved: boolean }) {
      if (!waiting.has(input.approvalId)) throw new FileReadError('approval-expired');
      const result = await store.decideApproval(input);
      waiting.get(input.approvalId)?.();
      return result;
    },
    release(runId: string) {
      grants.delete(runId);
    },
  };
}
