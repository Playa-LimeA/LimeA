import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import {
  permissionModeSchema,
  projectEditorSchema,
  RECENT_WORKSPACE_LIMIT,
} from '../../shared/contracts/workspaces.ts';
import type {
  Workspace,
  SandboxState,
  ProjectEditorInput,
  ProjectBinding,
} from '../../shared/contracts/workspaces.ts';
import type { ActiveConversationMode } from '../../shared/conversation-modes.ts';
import { fail } from './errors.ts';

const id = z.string().min(1).max(128);
const conversationMode = z.enum(['work', 'chat', 'learn']);
const workspaceColumns =
  'w.workspace_id AS workspaceId, w.root, w.kind, w.last_selected_at AS lastSelectedAt, w.visible, m.sort_order AS sortOrder, m.archived_at AS archivedAt';
const legacyColumns =
  'workspace_id AS workspaceId, root, kind, last_selected_at AS lastSelectedAt, visible, sort_order AS sortOrder, archived_at AS archivedAt';
const workspaceOrder = z
  .array(id)
  .max(RECENT_WORKSPACE_LIMIT)
  .refine((items) => new Set(items).size === items.length, '项目顺序含重复标识');
const normalize = (row: Record<string, unknown>): Workspace =>
  ({
    ...row,
    visible: Boolean(row['visible']),
    sortOrder: Number(row['sortOrder']),
    archivedAt: row['archivedAt'] == null ? null : Number(row['archivedAt']),
  }) as unknown as Workspace;

export function hasProjectFolders(db: DatabaseSync): boolean {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='project_folders'").get());
}

export function currentProjectBinding(
  db: DatabaseSync,
  workspaceId: string,
): ProjectBinding | null {
  return (
    (db
      .prepare(
        "SELECT root, project_revision AS revision FROM workspaces WHERE workspace_id=? AND kind='project'",
      )
      .get(workspaceId) as ProjectBinding | undefined) ?? null
  );
}

export function getActiveProject(
  db: DatabaseSync,
  workspaceId: string,
  mode: ActiveConversationMode,
) {
  const row = db
    .prepare(
      `SELECT ${workspaceColumns}${hasProjectFolders(db) ? ', w.project_name AS name, w.project_revision AS revision' : ''}
      FROM workspaces w JOIN workspace_modes m USING(workspace_id)
      WHERE w.workspace_id=? AND m.conversation_mode=? AND w.kind='project' AND w.visible=1 AND m.archived_at IS NULL`,
    )
    .get(workspaceId, mode);
  return row ? normalize(row) : null;
}

export function createWorkspaceRepositories(db: DatabaseSync, transact: <T>(action: () => T) => T) {
  const foldersAvailable = hasProjectFolders(db);
  const folderColumns = foldersAvailable
    ? ', w.project_name AS name, w.project_revision AS revision'
    : '';
  function withFolders(row: Record<string, unknown>): Workspace {
    const { name, revision, ...workspace } = normalize(row);
    if (!foldersAvailable || workspace.kind !== 'project') return workspace;
    return {
      ...workspace,
      ...(name == null ? {} : { name }),
      revision: revision ?? 0,
      folders: memberRows(workspace.workspaceId).map((member) => ({ path: member.path })),
    };
  }
  function memberRows(workspaceId: string, revision?: number): { path: string }[] {
    return db
      .prepare(
        `SELECT path FROM project_folders WHERE workspace_id=? AND removed_revision IS NULL
         ${revision === undefined ? '' : 'AND added_revision<=?'} ORDER BY position`,
      )
      .all(...(revision === undefined ? [workspaceId] : [workspaceId, revision])) as {
      path: string;
    }[];
  }
  const getWorkspace = (value: string): Workspace | null => {
    const row = db
      .prepare(`SELECT ${legacyColumns}${folderColumns} FROM workspaces w WHERE workspace_id = ?`)
      .get(id.parse(value));
    return row ? withFolders(row) : null;
  };
  /** 模式登记决定项目的可见范围：同一目录在不同模式各有一行，排序与归档互不影响。 */
  const listRegistered = (value: ActiveConversationMode, archived: boolean): Workspace[] => {
    const mode = conversationMode.parse(value);
    return db
      .prepare(
        `SELECT ${workspaceColumns}${folderColumns} FROM workspaces w
         JOIN workspace_modes m ON m.workspace_id = w.workspace_id AND m.conversation_mode = ?
         WHERE w.kind='project' AND w.visible=1 AND ${archived ? 'm.archived_at IS NOT NULL' : 'm.archived_at IS NULL AND w.last_selected_at > 0'}
         ORDER BY ${archived ? 'm.archived_at DESC' : 'm.sort_order ASC, m.added_at DESC'}, w.workspace_id DESC${archived ? '' : ' LIMIT ?'}`,
      )
      .all(...(archived ? [mode] : [mode, RECENT_WORKSPACE_LIMIT]))
      .map(withFolders);
  };
  const linkOf = (workspaceId: string, mode: ActiveConversationMode) =>
    db
      .prepare(
        'SELECT archived_at AS archivedAt FROM workspace_modes WHERE workspace_id=? AND conversation_mode=?',
      )
      .get(workspaceId, conversationMode.parse(mode)) as { archivedAt: number | null } | undefined;
  /** 首次在某模式选中或登记项目时插入该模式的登记，并把它放到本模式列表顶部。 */
  const link = (workspaceId: string, mode: ActiveConversationMode, raise: boolean) => {
    const parsed = conversationMode.parse(mode);
    if (linkOf(workspaceId, parsed)) {
      db.prepare(
        'UPDATE workspace_modes SET archived_at=NULL WHERE workspace_id=? AND conversation_mode=?',
      ).run(workspaceId, parsed);
      return;
    }
    if (raise)
      db.prepare(
        'UPDATE workspace_modes SET sort_order=sort_order+1 WHERE conversation_mode=? AND archived_at IS NULL',
      ).run(parsed);
    db.prepare(
      'INSERT INTO workspace_modes(workspace_id,conversation_mode,sort_order,added_at) VALUES (?,?,?,?)',
    ).run(workspaceId, parsed, 0, Date.now());
  };
  return {
    getWorkspace,
    findProjectByPrimary(root: string) {
      const row = db
        .prepare("SELECT workspace_id FROM workspaces WHERE root=? AND kind='project'")
        .get(root);
      return row ? getWorkspace(String(row['workspace_id'])) : null;
    },
    projectRoots(workspaceId: string, root: string, revision: number): string[] {
      const roots = memberRows(workspaceId, revision).map((member) => member.path);
      return roots.includes(root) ? [root, ...roots.filter((path) => path !== root)] : [];
    },
    saveProject(value: ProjectEditorInput & { workspaceId: string }, mode: ActiveConversationMode) {
      const { workspaceId, ...draft } = value;
      const input = projectEditorSchema.parse(draft);
      const folders = new Set(input.folders);
      if (folders.size !== input.folders.length || !folders.has(input.primary))
        fail('project-folders-invalid', '请选择一个主要文件夹，并移除重复目录');
      return transact(() => {
        const previous = input.projectId ? getWorkspace(input.projectId) : null;
        if (
          input.projectId &&
          (!previous ||
            previous.kind !== 'project' ||
            (!input.restore && !linkOf(workspaceId, mode)))
        )
          fail('workspace-missing', '项目在当前模式中不存在');
        if (previous && input.revision !== previous.revision)
          fail('project-changed', '项目已被修改，请重新打开编辑');
        if (input.restore) {
          if (!previous || previous.root !== input.primary)
            fail('project-changed', '项目的主要文件夹已变化，请重新选择');
          link(workspaceId, mode, true);
          db.prepare('UPDATE workspaces SET visible=1,last_selected_at=? WHERE workspace_id=?').run(
            Date.now(),
            workspaceId,
          );
          return getWorkspace(workspaceId)!;
        }
        const primaryOwner = db
          .prepare('SELECT workspace_id FROM workspaces WHERE root=?')
          .get(input.primary);
        if (primaryOwner && primaryOwner['workspace_id'] !== workspaceId)
          fail('project-primary-conflict', '这个文件夹已经是另一个项目的主要文件夹');

        const existing = new Set(previous?.folders?.map((member) => member.path));
        const removed = [...existing].filter((path) => !folders.has(path));
        if (
          removed.length &&
          db
            .prepare(
              `SELECT 1 FROM runs r WHERE r.workspace_id=? AND
            (r.status='running' OR EXISTS (
              SELECT 1 FROM command_executions c WHERE c.origin_run_id=r.run_id AND
                (c.status IN ('prepared','running','stopping','unknown') OR
                 c.cleanup_state IN ('pending','failed','unknown')))) LIMIT 1`,
            )
            .get(workspaceId)
        )
          fail('workspace-busy', '项目仍有运行中或尚未确认结束的任务');

        const revision = (previous?.revision ?? -1) + 1;
        if (previous) {
          db.prepare(
            'UPDATE workspaces SET root=?,project_name=?,project_revision=? WHERE workspace_id=?',
          ).run(input.primary, input.name, revision, workspaceId);
        } else {
          db.prepare(
            "INSERT INTO workspaces(workspace_id,root,kind,last_selected_at,project_name,project_revision) VALUES (?,?,'project',?,?,?)",
          ).run(id.parse(workspaceId), input.primary, Date.now(), input.name, revision);
          link(workspaceId, mode, true);
        }
        const remove = db.prepare(
          'UPDATE project_folders SET removed_revision=? WHERE workspace_id=? AND path=? AND removed_revision IS NULL',
        );
        for (const path of removed) remove.run(revision, workspaceId, path);
        const update = db.prepare(
          'UPDATE project_folders SET position=? WHERE workspace_id=? AND path=? AND removed_revision IS NULL',
        );
        const insert = db.prepare(
          'INSERT INTO project_folders(workspace_id,path,added_revision,position) VALUES (?,?,?,?)',
        );
        input.folders.forEach((path, index) => {
          if (existing.has(path)) update.run(index, workspaceId, path);
          else insert.run(workspaceId, path, revision, index);
        });
        return getWorkspace(workspaceId)!;
      });
    },
    listWorkspaceRoots(): string[] {
      return db
        .prepare('SELECT root FROM workspaces WHERE visible=1 ORDER BY root')
        .all()
        .map((row) => String(row['root']));
    },
    registerWorkspace(
      value: {
        workspaceId: string;
        root: string;
        kind: Workspace['kind'];
        selected: boolean;
      },
      mode: ActiveConversationMode = 'work',
    ): Workspace {
      const input = z
        .object({
          workspaceId: id,
          root: z.string().min(1).max(4096),
          kind: z.enum(['project', 'conversation']),
          selected: z.boolean(),
        })
        .strict()
        .parse(value);
      const parsedMode = conversationMode.parse(mode);
      return transact(() => {
        const existing = db
          .prepare('SELECT workspace_id AS id, kind FROM workspaces WHERE root = ?')
          .get(input.root);
        if (existing && existing['kind'] !== input.kind)
          fail('workspace-kind-conflict', '该目录已经登记为另一类工作区');
        const workspaceId = existing ? String(existing['id']) : input.workspaceId;
        const now = input.selected ? Date.now() : 0;
        db.prepare(
          'INSERT INTO workspaces(workspace_id,root,kind,last_selected_at) VALUES (?,?,?,?) ON CONFLICT(root) DO UPDATE SET visible=1,archived_at=NULL,last_selected_at=max(last_selected_at,excluded.last_selected_at)',
        ).run(workspaceId, input.root, input.kind, now);
        // 旧普通对话在准备默认目录时绑定，但历史运行的范围保持缺失，不补造权限。
        if (input.kind === 'conversation')
          db.prepare(
            'UPDATE sessions SET workspace_id=?, workspace_root=? WHERE workspace_id IS NULL AND workspace_root IS NULL AND workspace_bound_at IS NOT NULL',
          ).run(workspaceId, input.root);
        else {
          if (foldersAvailable && !existing)
            db.prepare(
              'INSERT INTO project_folders(workspace_id,path,added_revision,position) VALUES (?,?,0,0)',
            ).run(workspaceId, input.root);
          link(workspaceId, parsedMode, input.selected);
        }
        return getWorkspace(workspaceId)!;
      });
    },
    listWorkspaces(mode: ActiveConversationMode = 'work'): Workspace[] {
      return listRegistered(mode, false);
    },
    listArchivedWorkspaces(mode: ActiveConversationMode = 'work'): Workspace[] {
      return listRegistered(mode, true);
    },
    selectWorkspace(value: string, mode: ActiveConversationMode = 'work'): Workspace {
      const workspace = getWorkspace(value) ?? fail('workspace-missing', '工作区不存在');
      const existing = linkOf(workspace.workspaceId, mode);
      if (existing?.archivedAt != null) fail('workspace-archived', '项目已归档，请先恢复');
      return transact(() => {
        // 选择另一模式登记过的项目，即为当前模式建立自己的登记。
        if (!existing && workspace.kind === 'project') link(workspace.workspaceId, mode, true);
        db.prepare('UPDATE workspaces SET last_selected_at=?,visible=1 WHERE workspace_id=?').run(
          Date.now(),
          workspace.workspaceId,
        );
        return getWorkspace(workspace.workspaceId)!;
      });
    },
    removeWorkspace(value: string, mode: ActiveConversationMode = 'work'): void {
      const workspaceId = id.parse(value);
      const parsedMode = conversationMode.parse(mode);
      if (
        db.prepare("SELECT 1 FROM runs WHERE workspace_id=? AND status='running'").get(workspaceId)
      )
        fail('workspace-busy', '工作区仍有运行中的任务');
      transact(() => {
        if (!linkOf(workspaceId, parsedMode)) fail('workspace-missing', '项目未在当前模式登记');
        db.prepare('DELETE FROM workspace_modes WHERE workspace_id=? AND conversation_mode=?').run(
          workspaceId,
          parsedMode,
        );
        // 没有任何模式再登记时，目录本身也随之隐藏，避免残留不可见的项目行。
        if (!db.prepare('SELECT 1 FROM workspace_modes WHERE workspace_id=?').get(workspaceId))
          db.prepare("UPDATE workspaces SET visible=0 WHERE workspace_id=? AND kind='project'").run(
            workspaceId,
          );
      });
    },
    setWorkspaceArchived(
      value: { workspaceId: string; archived: boolean },
      mode: ActiveConversationMode = 'work',
    ): void {
      const input = z.object({ workspaceId: id, archived: z.boolean() }).strict().parse(value);
      const parsedMode = conversationMode.parse(mode);
      transact(() => {
        if (!linkOf(input.workspaceId, parsedMode))
          fail('workspace-missing', '项目未在当前模式登记');
        if (
          input.archived &&
          db
            .prepare("SELECT 1 FROM runs WHERE workspace_id=? AND status='running'")
            .get(input.workspaceId)
        )
          fail('workspace-busy', '项目仍有运行中的任务');
        db.prepare(
          'UPDATE workspace_modes SET archived_at=? WHERE workspace_id=? AND conversation_mode=?',
        ).run(input.archived ? Date.now() : null, input.workspaceId, parsedMode);
      });
    },
    setWorkspaceOrder(value: string[], mode: ActiveConversationMode = 'work'): void {
      const workspaceIds = workspaceOrder.parse(value);
      const parsedMode = conversationMode.parse(mode);
      transact(() => {
        const visibleIds = listRegistered(parsedMode, false).map(
          (workspace) => workspace.workspaceId,
        );
        if (
          visibleIds.length !== workspaceIds.length ||
          visibleIds.some((workspaceId) => !workspaceIds.includes(workspaceId))
        )
          fail('workspace-order-stale', '项目列表已变化，请重新排序');
        const update = db.prepare(
          'UPDATE workspace_modes SET sort_order=? WHERE workspace_id=? AND conversation_mode=? AND archived_at IS NULL',
        );
        workspaceIds.forEach((workspaceId, index) => update.run(index, workspaceId, parsedMode));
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
