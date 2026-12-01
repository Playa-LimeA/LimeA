import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { teamDirectSessionId } from '../../application/conversations/team-direct-session.ts';
import { sessionIdForRequest } from '../../application/conversations/request-session-id.ts';
import type { SyncTeamWorkStore } from '../../application/ports/team-work-store.ts';
import type { BeginRun } from '../../harness/ports/run-store.ts';
import { BLANK_CHARACTER_ID } from '../../shared/contracts/character-library.ts';
import { teamMemberId } from '../../shared/contracts/team-messaging.ts';
import { isTeamUserRun } from '../../shared/contracts/team-notice.ts';
import {
  externalTeamWorkDefaultSchema,
  externalTeamWorkSelectionSchema,
  setTeamWorkProjectSchema,
  teamWorkDispatchInputSchema,
  teamWorkTaskSchema,
  type TeamWorkPending,
} from '../../shared/contracts/team-work.ts';
import { consumeExternalWorkAuthorization, externalWorkAvailable } from './external-work.ts';
import type { PermissionMode } from '../../shared/contracts/workspaces.ts';
import { projectBindingSchema } from '../../shared/contracts/workspaces.ts';
import { fail } from './errors.ts';
import { parseAskInput } from '../../shared/contracts/tools/ask.ts';
import { todoSummarySchema } from '../../shared/contracts/tools/todo.ts';
import { sessionInputFits } from './session-inputs.ts';
import { availableScheduleOwner } from './team-automations.ts';
import { enqueueWorkNotices, readWorkNotice, workNoticeEnvelope } from './team-work-notices.ts';
import { getActiveProject } from './workspaces.ts';

type TeamWorkAdmission = Pick<BeginRun, 'sessionId' | 'runId' | 'requestKey' | 'content'> & {
  [
    K in
      | 'teamWorkSelection'
      | 'teamWorkTaskId'
      | 'externalAuthorizationId'
      | 'externalWorkBinding'
      | 'characterId'
      | 'conversationMode'
      | 'queuedInput'
      | 'origin'
      | 'agentTaskId'
      | 'source'
      | 'conversationCommand'
      | 'modelRef'
      | 'workspaceId'
      | 'permissionMode'
  ]?: BeginRun[K] | undefined;
};
const requestPrefix = 'team-work-dispatch:';
function externalSelection(db: DatabaseSync, runId: string) {
  if (!externalWorkAvailable(db)) return null;
  const value = db
    .prepare('SELECT external_choice FROM team_work_selections WHERE source_run_id=?')
    .get(runId)?.external_choice;
  return typeof value === 'string'
    ? externalTeamWorkSelectionSchema.parse(JSON.parse(value))
    : null;
}
const hasProjectBindings = (db: DatabaseSync) =>
  db
    .prepare('PRAGMA table_info(team_work_selections)')
    .all()
    .some((column) => column['name'] === 'project_binding');

function assertProject(db: DatabaseSync, workspaceId: string) {
  return (
    getActiveProject(db, workspaceId, 'work') ??
    fail('team-work-project', '所选项目已移除或归档，请重新选择工作项目')
  );
}

export function currentWorkOwner(db: DatabaseSync, sessionId: string, characterId: string) {
  return (
    teamDirectSessionId(characterId) === sessionId &&
    availableScheduleOwner(db, characterId) &&
    !!db
      .prepare('SELECT 1 FROM conversation_characters WHERE session_id=? AND character_id=?')
      .get(sessionId, characterId)
  );
}

export function checkTeamWorkRetry(
  db: DatabaseSync,
  input: TeamWorkAdmission,
  previousRunId: string,
) {
  if (
    input.teamWorkSelection ||
    (isTeamUserRun(input.requestKey) &&
      input.characterId &&
      input.sessionId === teamDirectSessionId(input.characterId))
  ) {
    if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='team_work_selections'").get()) return;
    const stored = db
      .prepare(
        'SELECT workspace_id,permission_override FROM team_work_selections WHERE source_run_id=?',
      )
      .get(previousRunId);
    if (
      (stored?.workspace_id ?? null) !== (input.teamWorkSelection?.workspaceId ?? null) ||
      (stored?.permission_override ?? null) !== (input.teamWorkSelection?.permissionMode ?? null) ||
      JSON.stringify(externalSelection(db, previousRunId)) !==
        JSON.stringify(input.teamWorkSelection?.external ?? null)
    )
      fail('request-key-conflict', '重复请求的项目或权限选择不一致');
    if (input.teamWorkSelection?.external) {
      const value = db
        .prepare(
          `SELECT json_extract(project_binding,'$.revision') AS revision
        FROM team_work_selections WHERE source_run_id=?`,
        )
        .get(previousRunId);
      if (value?.revision !== input.teamWorkSelection.projectRevision)
        fail('request-key-conflict', '重复请求的外部工作项目版本不一致');
    }
  }
  if (
    (input.teamWorkTaskId || input.requestKey.startsWith(requestPrefix)) &&
    (!input.teamWorkTaskId ||
      !db
        .prepare('SELECT 1 FROM team_work_tasks WHERE task_id=? AND work_run_id=?')
        .get(input.teamWorkTaskId, previousRunId))
  )
    fail('team-work-admission', '工作运行归属不一致');
}

// Called inside beginRun, after the run, both messages and character snapshot have been written.
export function bindTeamWorkRun(db: DatabaseSync, input: TeamWorkAdmission) {
  if (input.teamWorkSelection) {
    if (
      !input.characterId ||
      input.conversationMode !== 'chat' ||
      !isTeamUserRun(input.requestKey) ||
      input.queuedInput ||
      input.origin ||
      input.agentTaskId ||
      input.conversationCommand ||
      input.source === 'command-notification' ||
      !currentWorkOwner(db, input.sessionId, input.characterId)
    )
      fail('team-work-selection', '只有当前用户发起的角色私聊可保存工作项目');
    const project = assertProject(db, input.teamWorkSelection.workspaceId);
    if (
      input.teamWorkSelection.projectRevision !== undefined &&
      input.teamWorkSelection.projectRevision !== project.revision
    )
      fail('team-work-project', '项目目录已变化，请重新确认工作项目');
    db.prepare(
      'INSERT INTO team_work_selections(source_run_id,workspace_id,permission_override) VALUES(?,?,?)',
    ).run(
      input.runId,
      input.teamWorkSelection.workspaceId,
      input.teamWorkSelection.permissionMode ?? null,
    );
    if (input.teamWorkSelection.external) {
      if (
        !externalWorkAvailable(db) ||
        !input.externalAuthorizationId ||
        project.revision === undefined ||
        input.teamWorkSelection.projectRevision !== project.revision
      )
        fail('external-work-confirmation-invalid', '外部工作交办需要确认当前项目和执行器');
      consumeExternalWorkAuthorization(db, input.runId, input.externalAuthorizationId);
      db.prepare('UPDATE team_work_selections SET external_choice=? WHERE source_run_id=?').run(
        JSON.stringify(input.teamWorkSelection.external),
        input.runId,
      );
    }
    if (project.revision !== undefined && hasProjectBindings(db))
      db.prepare('UPDATE team_work_selections SET project_binding=? WHERE source_run_id=?').run(
        JSON.stringify({ root: project.root, revision: project.revision }),
        input.runId,
      );
  }
  if (!input.teamWorkTaskId && !input.requestKey.startsWith(requestPrefix)) return;
  const task =
    input.teamWorkTaskId &&
    db.prepare('SELECT * FROM team_work_tasks WHERE task_id=?').get(input.teamWorkTaskId);
  if (
    !task ||
    task.work_run_id ||
    task.launch_error ||
    task.request_key !== input.requestKey ||
    task.workspace_id !== input.workspaceId ||
    task.permission_mode !== input.permissionMode ||
    (task.external_choice
      ? !input.externalWorkBinding ||
        task.external_choice !== JSON.stringify(input.externalWorkBinding.selection) ||
        !!input.modelRef
      : !!input.externalWorkBinding || !task.offering_id || task.offering_id !== input.modelRef) ||
    task.instructions !== input.content ||
    input.sessionId !== sessionIdForRequest(input.requestKey) ||
    input.conversationMode !== 'work' ||
    (input.characterId && input.characterId !== BLANK_CHARACTER_ID) ||
    input.agentTaskId ||
    input.origin ||
    input.queuedInput ||
    input.conversationCommand ||
    input.source === 'command-notification' ||
    !currentWorkOwner(db, String(task.source_session_id), String(task.character_id)) ||
    task.delivery_closed === 1
  )
    fail('team-work-admission', '交办归属、角色或执行快照已变化');
  const activeProject = assertProject(db, String(task.workspace_id));
  if (input.externalWorkBinding) {
    const snapshot = db
      .prepare('SELECT project_binding FROM team_work_selections WHERE source_run_id=?')
      .get(task.source_run_id!);
    const { workspaceRoot, projectRevision } = input.externalWorkBinding;
    if (
      activeProject.root !== workspaceRoot ||
      activeProject.revision !== projectRevision ||
      typeof snapshot?.project_binding !== 'string' ||
      JSON.stringify(projectBindingSchema.parse(JSON.parse(snapshot.project_binding))) !==
        JSON.stringify({ root: workspaceRoot, revision: projectRevision })
    )
      fail('team-work-project', '交办项目目录已变化');
  }
  db.prepare(
    'UPDATE team_work_tasks SET work_run_id=?,work_session_id=?,updated_at=? WHERE task_id=?',
  ).run(input.runId, input.sessionId, Date.now(), task.task_id!);
}

/** Shared by the full task detail and the office's content-free activity projection (task t, run r). */
export const pendingRunApprovalSql = (db: DatabaseSync) => `EXISTS(
  SELECT 1 FROM tool_approvals a JOIN tool_executions e USING(execution_id)
  WHERE e.run_id=r.run_id AND a.status='pending')${
    externalWorkAvailable(db)
      ? ` OR EXISTS(
    SELECT 1 FROM external_work_approvals a WHERE a.run_id=r.run_id AND a.state='pending'
    AND a.expires_at>unixepoch('subsec')*1000)`
      : ''
  }`;
export const teamWorkStatusSql = (db: DatabaseSync) => `CASE
  WHEN t.launch_error IS NOT NULL THEN 'failed' WHEN t.work_run_id IS NULL THEN 'queued'
  WHEN r.run_id IS NULL THEN 'interrupted' WHEN r.status<>'running' THEN r.status
  WHEN ${pendingRunApprovalSql(db)} THEN 'waiting-approval'
  WHEN EXISTS(SELECT 1 FROM team_work_questions wq JOIN tool_questions q ON q.question_id=wq.parent_question_id
    JOIN tool_questions child ON child.question_id=wq.child_question_id
    WHERE wq.task_id=t.task_id AND q.status='pending' AND child.status='pending') THEN 'waiting-user'
  WHEN EXISTS(SELECT 1 FROM team_work_questions wq JOIN tool_questions q ON q.question_id=wq.parent_question_id
    WHERE wq.task_id=t.task_id AND q.status='pending') THEN 'waiting-role'
  ELSE 'running' END`;

export function pendingTask(db: DatabaseSync, taskId: string): TeamWorkPending | null {
  const row = db
    .prepare(
      `SELECT t.task_id AS taskId,t.source_session_id AS sourceSessionId,t.source_run_id AS sourceRunId,
    t.source_execution_id AS sourceExecutionId,t.character_id AS characterId,t.workspace_id AS workspaceId,t.permission_mode AS permissionMode,
    t.title,t.instructions,t.request_key AS requestKey,t.profile_id AS profileId,t.offering_id AS offeringId,t.work_session_id AS workSessionId,
    t.work_run_id AS workRunId,t.created_at AS createdAt,coalesce(r.finished_at,t.updated_at) AS updatedAt,
    ${teamWorkStatusSql(db)} AS status,
    CASE WHEN t.launch_error IS NOT NULL THEN t.launch_error WHEN r.status='completed' THEN
      (SELECT nullif(group_concat(content,''),'') FROM (
        SELECT p.content FROM message_parts p WHERE p.message_id=r.output_message_id AND p.kind='text'
        AND p.ordinal>coalesce((SELECT max(e.ordinal) FROM message_parts e WHERE e.message_id=r.output_message_id AND e.kind='tool'),-1)
        ORDER BY p.ordinal)) ELSE r.error_code END AS result
    FROM team_work_tasks t LEFT JOIN runs r ON r.run_id=t.work_run_id AND r.session_id=t.work_session_id
    WHERE t.task_id=?`,
    )
    .get(taskId) as unknown as TeamWorkPending | undefined;
  if (!row) return null;
  const selection = externalSelection(db, row.sourceRunId);
  if (selection) {
    row.external = selection;
    row.externalAgentId = selection.agentId;
  }
  if (hasProjectBindings(db)) {
    const binding = db
      .prepare('SELECT project_binding FROM team_work_selections WHERE source_run_id=?')
      .get(row.sourceRunId);
    if (typeof binding?.['project_binding'] === 'string')
      row.projectBinding = projectBindingSchema.parse(JSON.parse(binding['project_binding']));
  }
  const summary = row.workRunId
    ? db
        .prepare(
          `SELECT json_extract(result_json,'$.summary') AS counts FROM tool_executions
      WHERE run_id=? AND name='Todo' AND status='succeeded'
      ORDER BY finished_at DESC,rowid DESC LIMIT 1`,
        )
        .get(row.workRunId)
    : undefined;
  if (typeof summary?.counts === 'string') {
    const counts = todoSummarySchema.safeParse(JSON.parse(summary.counts));
    if (counts.success) row.progress = counts.data;
  }
  const issue = workDeliveryIssue(db, row);
  return issue ? { ...row, deliveryIssue: issue } : row;
}

function workDeliveryIssue(
  db: DatabaseSync,
  task: TeamWorkPending,
): TeamWorkPending['deliveryIssue'] {
  if (
    db
      .prepare('SELECT 1 FROM team_work_tasks WHERE task_id=? AND delivery_closed=1')
      .get(task.taskId)
  )
    return 'role-unavailable';
  const parent =
    task.status === 'waiting-role'
      ? db
          .prepare(
            `SELECT w.parent_question_id AS id,e.input_json,child.status AS child_status FROM team_work_questions w JOIN tool_questions q ON q.question_id=w.parent_question_id
        JOIN tool_executions e ON e.execution_id=q.execution_id
        LEFT JOIN tool_questions child ON child.question_id=w.child_question_id
        WHERE w.task_id=? AND q.status='pending' ORDER BY q.created_at LIMIT 1`,
          )
          .get(task.taskId)
      : null;
  if (parent?.child_status && parent.child_status !== 'pending') return 'role-interrupted';
  const inputId = parent
    ? 'team-work:ask:' + parent.id
    : ['completed', 'failed', 'cancelled', 'interrupted'].includes(task.status)
      ? 'team-work:result:' + task.taskId
      : null;
  if (!inputId) return;
  const delivery = db
    .prepare(
      `SELECT i.state,r.status,q.pause_reason,q.paused FROM session_inputs i JOIN session_input_queues q USING(session_id)
    LEFT JOIN runs r ON r.run_id=i.run_id WHERE i.input_id=? AND i.session_id=?`,
    )
    .get(inputId, task.sourceSessionId);
  if (
    delivery?.state === 'queued' &&
    delivery.paused === 1 &&
    (delivery.pause_reason === 'model-unavailable' || delivery.pause_reason === 'dispatch-failed')
  )
    return delivery.pause_reason;
  if (
    delivery?.state === 'deleted' ||
    (delivery?.state === 'dispatched' &&
      (['interrupted', 'cancelled', 'failed'].includes(String(delivery.status)) ||
        (parent && delivery.status === 'completed')))
  )
    return 'role-interrupted';
  if (!delivery) {
    const content = workNoticeEnvelope(
      parent
        ? {
            type: 'team-work-question',
            task,
            questionId: String(parent.id),
            questions: parseAskInput(JSON.parse(String(parent.input_json))).questions,
            instructions: task.instructions.slice(0, 4000),
          }
        : { type: 'team-work-result', task },
    );
    if (!sessionInputFits(db, task.sourceSessionId, content)) return 'queue-full';
  }
  if (
    (!delivery || delivery.state === 'queued') &&
    db
      .prepare("SELECT 1 FROM runs WHERE session_id=? AND status='running'")
      .get(task.sourceSessionId)
  )
    return 'role-busy';
  return;
}

export function createTeamWorkRepositories(
  db: DatabaseSync,
  transact: <T>(action: () => T) => T,
  defaultPermission: () => PermissionMode,
): SyncTeamWorkStore {
  return {
    findExternalTeamWorkRun(raw) {
      const input = z
        .object({
          characterId: teamMemberId,
          requestKey: z.string().uuid(),
          content: z.string().trim().min(1).max(1_048_576),
          workspaceId: z.string().min(1).max(128),
          projectRevision: projectBindingSchema.shape.revision,
          modelRef: z.string().min(1).max(256).optional(),
        })
        .strict()
        .parse(raw);
      const sessionId = teamDirectSessionId(input.characterId);
      if (!externalWorkAvailable(db) || !currentWorkOwner(db, sessionId, input.characterId))
        return null;
      const row = db
        .prepare(
          `SELECT r.run_id,r.model_ref,m.content,s.workspace_id,
        json_extract(s.project_binding,'$.revision') AS project_revision
        FROM runs r JOIN team_work_selections s ON s.source_run_id=r.run_id
        JOIN external_work_authorizations a ON a.run_id=r.run_id
        JOIN messages m ON m.message_id=r.input_message_id
        WHERE r.session_id=? AND r.request_key=? AND s.external_choice IS NOT NULL AND s.permission_override='full'`,
        )
        .get(sessionId, input.requestKey);
      if (!row) return null;
      if (
        row.content !== input.content ||
        row.workspace_id !== input.workspaceId ||
        row.project_revision !== input.projectRevision ||
        (input.modelRef && input.modelRef !== row.model_ref)
      )
        fail('request-key-conflict', '重复请求的正文、项目或模型选择不一致');
      return String(row.run_id);
    },
    getTeamWorkExternalSelection: (runId) => externalSelection(db, runId),
    getTeamWorkExternalDefault(raw) {
      const characterId = teamMemberId.parse(raw);
      if (!externalWorkAvailable(db) || !availableScheduleOwner(db, characterId)) return null;
      const value = db
        .prepare('SELECT choice FROM team_work_external_defaults WHERE character_id=?')
        .get(characterId)?.choice;
      return typeof value === 'string'
        ? externalTeamWorkDefaultSchema.parse(JSON.parse(value))
        : null;
    },
    setTeamWorkExternalDefault(raw, rawSelection) {
      const characterId = teamMemberId.parse(raw);
      const selection = externalTeamWorkDefaultSchema.nullable().parse(rawSelection);
      return transact(() => {
        if (!externalWorkAvailable(db) || !availableScheduleOwner(db, characterId))
          fail('team-work-selection', '当前团队成员不可用');
        if (!selection)
          db.prepare('DELETE FROM team_work_external_defaults WHERE character_id=?').run(
            characterId,
          );
        else
          db.prepare(
            `INSERT INTO team_work_external_defaults(character_id,choice) VALUES (?,?)
          ON CONFLICT(character_id) DO UPDATE SET choice=excluded.choice`,
          ).run(characterId, JSON.stringify(selection));
        return selection;
      });
    },
    teamWorkEffectStatus(executionId) {
      return db
        .prepare('SELECT 1 FROM team_work_tasks WHERE source_execution_id=?')
        .get(executionId)
        ? 'completed'
        : null;
    },
    invalidTeamWorkWaits() {
      const waiting = db
        .prepare(
          `SELECT DISTINCT t.work_run_id,t.source_session_id,t.character_id,t.delivery_closed
        FROM team_work_tasks t JOIN runs r ON r.run_id=t.work_run_id AND r.status='running'
        JOIN team_work_questions w ON w.task_id=t.task_id JOIN tool_questions q ON q.question_id=w.parent_question_id
        WHERE q.status='pending'`,
        )
        .all();
      return waiting
        .filter(
          (t) =>
            t.delivery_closed === 1 ||
            !currentWorkOwner(db, String(t.source_session_id), String(t.character_id)),
        )
        .map((t) => String(t.work_run_id));
    },
    registerTeamWork(executionId, raw, model) {
      const input = teamWorkDispatchInputSchema.parse(raw);
      return transact(() => {
        const actor = db
          .prepare(
            `SELECT e.input_json,r.run_id,r.request_key,r.session_id,c.character_id,s.workspace_id,s.permission_override
          FROM tool_executions e JOIN runs r USING(run_id) JOIN conversation_characters c USING(session_id)
          JOIN run_characters rc USING(run_id) JOIN team_work_selections s ON s.source_run_id=r.run_id
          WHERE e.execution_id=? AND e.name='TeamWorkDispatch' AND e.status='running' AND r.status='running'
          AND json_extract(rc.snapshot,'$.characterId')=c.character_id`,
          )
          .get(executionId);
        if (
          !actor ||
          !isTeamUserRun(String(actor.request_key)) ||
          !currentWorkOwner(db, String(actor.session_id), String(actor.character_id))
        )
          fail('team-work-selection', '请在本条私聊消息选择工作项目后再交办');
        if (
          JSON.stringify(
            teamWorkDispatchInputSchema.parse(JSON.parse(String(actor.input_json))),
          ) !== JSON.stringify(input) ||
          (input.permissionMode && input.permissionMode !== actor.permission_override)
        )
          fail('team-work-permission', '工具参数与用户本次确认不一致');
        const previous = db
          .prepare('SELECT task_id,source_execution_id FROM team_work_tasks WHERE source_run_id=?')
          .get(actor.run_id!);
        if (previous) {
          if (previous.source_execution_id !== executionId)
            fail('team-work-duplicate', '这轮私聊已登记一条交办');
          return pendingTask(db, String(previous.task_id))!;
        }
        assertProject(db, String(actor.workspace_id));
        const external = externalSelection(db, String(actor.run_id));
        const taskId = randomUUID(),
          now = Date.now();
        db.prepare(
          `INSERT INTO team_work_tasks(task_id,source_run_id,source_session_id,source_execution_id,character_id,workspace_id,
          permission_mode,title,instructions,request_key,profile_id,offering_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        ).run(
          taskId,
          actor.run_id!,
          actor.session_id!,
          executionId,
          actor.character_id!,
          actor.workspace_id!,
          actor.permission_override ?? defaultPermission(),
          input.title,
          input.instructions,
          requestPrefix + taskId,
          external ? null : model.profileId,
          external ? null : model.offeringId,
          now,
          now,
        );
        if (external)
          db.prepare('UPDATE team_work_tasks SET external_choice=? WHERE task_id=?').run(
            JSON.stringify(external),
            taskId,
          );
        return pendingTask(db, taskId)!;
      });
    },
    listTeamWorkTasks(sessionId) {
      const owner = db
        .prepare('SELECT character_id FROM conversation_characters WHERE session_id=?')
        .get(sessionId);
      if (!owner || !currentWorkOwner(db, sessionId, String(owner.character_id))) return [];
      return db
        .prepare(
          'SELECT task_id FROM team_work_tasks WHERE source_session_id=? AND character_id=? ORDER BY created_at DESC,rowid DESC',
        )
        .all(sessionId, owner.character_id!)
        .map((row) => teamWorkTaskSchema.parse(pendingTask(db, String(row.task_id))));
    },
    getTeamWorkProject(raw) {
      const characterId = teamMemberId.parse(raw);
      if (!availableScheduleOwner(db, characterId)) return null;
      const row = db
        .prepare('SELECT workspace_id FROM team_work_projects WHERE character_id=?')
        .get(characterId);
      return row ? getActiveProject(db, String(row.workspace_id), 'work') : null;
    },
    setTeamWorkProject(raw, verifiedDirectory) {
      const { characterId, workspaceId, readProject } = setTeamWorkProjectSchema.parse(raw);
      return transact(() => {
        if (!availableScheduleOwner(db, characterId))
          fail('team-work-owner', '角色已不在公司名册中');
        if (workspaceId === null) {
          db.prepare('DELETE FROM team_work_projects WHERE character_id=?').run(characterId);
          return null;
        }
        const project = assertProject(db, workspaceId);
        if (readProject) {
          const access = db
            .prepare('SELECT revision FROM team_read_access WHERE character_id=?')
            .get(characterId);
          if (
            readProject.root !== project.root ||
            readProject.revision !== (project.revision ?? 0) ||
            readProject.accessRevision !== (access?.revision ?? 0) ||
            (verifiedDirectory && verifiedDirectory.path !== project.root)
          )
            fail('team-read-settings-changed', '角色工作区或文件权限已变化，请刷新后重试');
        }
        db.prepare(
          `INSERT INTO team_work_projects(character_id,workspace_id) VALUES(?,?)
           ON CONFLICT(character_id) DO UPDATE SET workspace_id=excluded.workspace_id`,
        ).run(characterId, workspaceId);
        if (readProject)
          db.prepare(
            `INSERT INTO team_read_access(character_id, directory, directory_identity, revision)
             VALUES (?, ?, ?, 1) ON CONFLICT(character_id) DO UPDATE SET
               directory=excluded.directory, directory_identity=excluded.directory_identity,
               revision=team_read_access.revision+1
             WHERE team_read_access.directory IS NOT excluded.directory
                OR team_read_access.directory_identity IS NOT excluded.directory_identity`,
          ).run(characterId, verifiedDirectory?.path ?? null, verifiedDirectory?.identity ?? null);
        return project;
      });
    },
    pendingTeamWork() {
      return db
        .prepare(
          'SELECT task_id FROM team_work_tasks WHERE work_run_id IS NULL AND launch_error IS NULL ORDER BY created_at,rowid',
        )
        .all()
        .map((row) => pendingTask(db, String(row.task_id))!);
    },
    failTeamWork(taskId, reason) {
      db.prepare(
        'UPDATE team_work_tasks SET launch_error=?,updated_at=? WHERE task_id=? AND work_run_id IS NULL AND launch_error IS NULL',
      ).run(reason.slice(0, 2048) || '交办启动失败', Date.now(), taskId);
    },
    teamWorkForRun(runId) {
      const row = db
        .prepare('SELECT task_id FROM team_work_tasks WHERE work_run_id=? OR source_run_id=?')
        .get(runId, runId);
      return row ? pendingTask(db, String(row.task_id)) : null;
    },
    enqueueTeamWorkNotices() {
      return transact(() => enqueueWorkNotices(db));
    },
    getTeamWorkNotice(inputId, sessionId) {
      return readWorkNotice(db, inputId, sessionId);
    },
  };
}
