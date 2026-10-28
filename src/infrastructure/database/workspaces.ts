import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { permissionModeSchema, RECENT_WORKSPACE_LIMIT } from '../../shared/contracts/workspaces.ts';
import type { Workspace, SandboxState } from '../../shared/contracts/workspaces.ts';
import { fail } from './errors.ts';

const id = z.string().min(1).max(128);
const columns =
  'workspace_id AS workspaceId, root, kind, last_selected_at AS lastSelectedAt, visible, sort_order AS sortOrder, archived_at AS archivedAt';
const workspaceOrder = z
  .array(id)
  .max(RECENT_WORKSPACE_LIMIT)
  .refine((items) => new Set(items).size === items.length, '项目顺序含重复标识');
export function createWorkspaceRepositories(db: DatabaseSync, transact: <T>(action: () => T) => T) {
  const normalize = (row: Record<string, unknown>): Workspace =>
    ({
      ...row,
      visible: Boolean(row['visible']),
      sortOrder: Number(row['sortOrder']),
      archivedAt: row['archivedAt'] == null ? null : Number(row['archivedAt']),
    }) as unknown as Workspace;
  const getWorkspace = (value: string): Workspace | null => {
    const row = db
      .prepare(`SELECT ${columns} FROM workspaces WHERE workspace_id = ?`)
      .get(id.parse(value));
    return row ? normalize(row as Record<string, unknown>) : null;
  };
  const listVisibleWorkspaces = (): Workspace[] =>
    db
      .prepare(
        `SELECT ${columns} FROM workspaces WHERE kind='project' AND visible=1 AND archived_at IS NULL AND last_selected_at>0 ORDER BY sort_order ASC,last_selected_at DESC,workspace_id DESC LIMIT ?`,
      )
      .all(RECENT_WORKSPACE_LIMIT)
      .map((row) => normalize(row as Record<string, unknown>));
  return {
    getWorkspace,
    registerWorkspace(value: {
      workspaceId: string;
      root: string;
      kind: Workspace['kind'];
      selected: boolean;
    }): Workspace {
      const input = z
        .object({
          workspaceId: id,
          root: z.string().min(1).max(4096),
          kind: z.enum(['project', 'conversation']),
          selected: z.boolean(),
        })
        .strict()
        .parse(value);
      return transact(() => {
        const existing = db
          .prepare('SELECT workspace_id AS id, kind FROM workspaces WHERE root = ?')
          .get(input.root);
        if (existing && existing['kind'] !== input.kind)
          fail('workspace-kind-conflict', '该目录已经登记为另一类工作区');
        const workspaceId = existing ? String(existing['id']) : input.workspaceId;
        const now = input.selected ? Date.now() : 0;
        if (!existing && input.kind === 'project' && input.selected)
          db.prepare(
            "UPDATE workspaces SET sort_order=sort_order+1 WHERE kind='project' AND visible=1 AND archived_at IS NULL AND last_selected_at>0",
          ).run();
        db.prepare(
          'INSERT INTO workspaces(workspace_id,root,kind,last_selected_at) VALUES (?,?,?,?) ON CONFLICT(root) DO UPDATE SET visible=1,archived_at=NULL,last_selected_at=max(last_selected_at,excluded.last_selected_at)',
        ).run(workspaceId, input.root, input.kind, now);
        // 旧普通对话在准备默认目录时绑定，但历史运行的范围保持缺失，不补造权限。
        if (input.kind === 'conversation')
          db.prepare(
            'UPDATE sessions SET workspace_id=?, workspace_root=? WHERE workspace_id IS NULL AND workspace_root IS NULL AND workspace_bound_at IS NOT NULL',
          ).run(workspaceId, input.root);
        return getWorkspace(workspaceId)!;
      });
    },
    listWorkspaces(): Workspace[] {
      return listVisibleWorkspaces();
    },
    listArchivedWorkspaces(): Workspace[] {
      return db
        .prepare(
          `SELECT ${columns} FROM workspaces WHERE kind='project' AND archived_at IS NOT NULL ORDER BY archived_at DESC,workspace_id DESC`,
        )
        .all()
        .map((row) => normalize(row as Record<string, unknown>));
    },
    selectWorkspace(value: string): Workspace {
      const workspace = getWorkspace(value) ?? fail('workspace-missing', '工作区不存在');
      if (workspace.archivedAt != null) fail('workspace-archived', '项目已归档，请先恢复');
      db.prepare('UPDATE workspaces SET last_selected_at=?,visible=1 WHERE workspace_id=?').run(
        Date.now(),
        workspace.workspaceId,
      );
      return getWorkspace(workspace.workspaceId)!;
    },
    removeWorkspace(value: string): void {
      const workspaceId = id.parse(value);
      if (
        db.prepare("SELECT 1 FROM runs WHERE workspace_id=? AND status='running'").get(workspaceId)
      )
        fail('workspace-busy', '工作区仍有运行中的任务');
      db.prepare("UPDATE workspaces SET visible=0 WHERE workspace_id=? AND kind='project'").run(
        workspaceId,
      );
    },
    setWorkspaceArchived(value: { workspaceId: string; archived: boolean }): void {
      const input = z.object({ workspaceId: id, archived: z.boolean() }).strict().parse(value);
      transact(() => {
        const workspace = getWorkspace(input.workspaceId);
        if (!workspace || workspace.kind !== 'project')
          fail('workspace-missing', '项目工作区不存在');
        if (
          input.archived &&
          db
            .prepare("SELECT 1 FROM runs WHERE workspace_id=? AND status='running'")
            .get(input.workspaceId)
        )
          fail('workspace-busy', '项目仍有运行中的任务');
        db.prepare(
          "UPDATE workspaces SET archived_at=?,visible=1 WHERE workspace_id=? AND kind='project'",
        ).run(input.archived ? Date.now() : null, input.workspaceId);
      });
    },
    setWorkspaceOrder(value: string[]): void {
      const workspaceIds = workspaceOrder.parse(value);
      transact(() => {
        const visibleIds = listVisibleWorkspaces().map((workspace) => workspace.workspaceId);
        if (
          visibleIds.length !== workspaceIds.length ||
          visibleIds.some((workspaceId) => !workspaceIds.includes(workspaceId))
        )
          fail('workspace-order-stale', '项目列表已变化，请重新排序');
        const update = db.prepare(
          "UPDATE workspaces SET sort_order=? WHERE workspace_id=? AND kind='project' AND visible=1 AND archived_at IS NULL",
        );
        workspaceIds.forEach((workspaceId, index) => update.run(index, workspaceId));
      });
    },
    setPermission(value: { sessionId: string; mode: unknown }): void {
      const input = z.object({ sessionId: id, mode: permissionModeSchema }).strict().parse(value);
      transact(() => {
        if (!db.prepare('SELECT 1 FROM sessions WHERE session_id=?').get(input.sessionId))
          fail('session-missing', '会话不存在');
        db.prepare('UPDATE sessions SET permission_mode=? WHERE session_id=?').run(
          input.mode,
          input.sessionId,
        );
      });
    },
    setReasoningLevel(value: { sessionId: string; level: unknown }): void {
      const input = z
        .object({
          sessionId: id,
          level: z
            .string()
            .min(1)
            .max(64)
            .regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/),
        })
        .strict()
        .parse(value);
      transact(() => {
        if (!db.prepare('SELECT 1 FROM sessions WHERE session_id=?').get(input.sessionId))
          fail('session-missing', '会话不存在');
        db.prepare('UPDATE sessions SET reasoning_level=? WHERE session_id=?').run(
          input.level,
          input.sessionId,
        );
      });
    },
    getSandboxSetup(): { attempted: boolean; state: SandboxState } | null {
      const row = db
        .prepare(
          'SELECT attempted,status,error_code AS errorCode FROM sandbox_setup WHERE singleton=1',
        )
        .get();
      return row
        ? {
            attempted: Boolean(row['attempted']),
            state: {
              status: row['status'] as SandboxState['status'],
              platform: process.platform,
              ...(row['errorCode'] ? { errorCode: String(row['errorCode']) } : {}),
            },
          }
        : null;
    },
    saveSandboxSetup(input: { attempted: boolean; state: SandboxState }): void {
      db.prepare(
        'INSERT INTO sandbox_setup(singleton,attempted,status,error_code,updated_at) VALUES (1,?,?,?,?) ON CONFLICT(singleton) DO UPDATE SET attempted=excluded.attempted,status=excluded.status,error_code=excluded.error_code,updated_at=excluded.updated_at',
      ).run(Number(input.attempted), input.state.status, input.state.errorCode ?? null, Date.now());
    },
  };
}
