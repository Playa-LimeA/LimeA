import type { DatabaseSync } from 'node:sqlite';
import { parseAskInput } from '../../shared/contracts/tools/ask.ts';
import {
  teamWorkQuestionPrefix,
  teamWorkResultPrefix,
  teamWorkTaskSchema,
  type TeamWorkNotice,
} from '../../shared/contracts/team-work.ts';
import { afterInputRemoval, enqueueSessionInput } from './session-inputs.ts';
import { currentWorkOwner, pendingTask } from './team-work.ts';

const pendingQuestions = `SELECT w.task_id,q.question_id,e.input_json FROM team_work_questions w
 JOIN team_work_tasks t ON t.task_id=w.task_id AND t.delivery_closed=0
 JOIN tool_questions q ON q.question_id=w.parent_question_id AND q.run_id=t.work_run_id
 JOIN tool_executions e ON e.execution_id=q.execution_id AND e.name='Ask' AND e.status='running'
 JOIN runs r ON r.run_id=q.run_id AND r.status='running'
 WHERE w.child_question_id IS NULL AND q.status='pending' AND (q.deadline_at IS NULL OR q.deadline_at>?)`;

function makeNotice(db: DatabaseSync, inputId: string): TeamWorkNotice | null {
  if (inputId.startsWith(teamWorkQuestionPrefix)) {
    const questionId = inputId.slice(teamWorkQuestionPrefix.length);
    const q = db.prepare(pendingQuestions + ' AND q.question_id=?').get(Date.now(), questionId);
    if (!q) return null;
    const pending = pendingTask(db, String(q.task_id));
    if (!pending) return null;
    const task = teamWorkTaskSchema.parse(pending);
    const { questions } = parseAskInput(JSON.parse(String(q.input_json)));
    return {
      type: 'team-work-question',
      task,
      questionId,
      questions,
      instructions: pending.instructions.slice(0, 4000),
    };
  }
  if (!inputId.startsWith(teamWorkResultPrefix)) return null;
  const task = pendingTask(db, inputId.slice(teamWorkResultPrefix.length));
  return task && ['completed', 'failed', 'cancelled', 'interrupted'].includes(task.status)
    ? { type: 'team-work-result', task: teamWorkTaskSchema.parse(task) }
    : null;
}

// The model sees only shared content. Host authorization independently checks the durable queue row.
export function workNoticeEnvelope(notice: TeamWorkNotice) {
  const { task } = notice;
  const previewLength = 32_000;
  const characters =
    task.result && task.result.length > previewLength ? Array.from(task.result) : null;
  return JSON.stringify(
    notice.type === 'team-work-question'
      ? {
          type: notice.type,
          taskId: task.taskId,
          title: task.title,
          questionId: notice.questionId,
          instructions: notice.instructions,
          questions: notice.questions,
        }
      : {
          type: notice.type,
          taskId: task.taskId,
          title: task.title,
          status: task.status,
          // Keep the complete result in the receipt and bound automatic model input.
          result:
            characters && characters.length > previewLength
              ? characters.slice(0, previewLength).join('') + '…'
              : task.result,
        },
  );
}

export function readWorkNotice(
  db: DatabaseSync,
  inputId: string,
  sessionId: string,
  expectedContent?: string,
): TeamWorkNotice | null {
  const i = db
    .prepare(
      `SELECT i.content FROM session_inputs i WHERE i.input_id=? AND i.session_id=? AND i.request_key=i.input_id
    AND i.state IN ('queued','dispatched') AND i.input_context IS NULL AND i.plugin_tool IS NULL`,
    )
    .get(inputId, sessionId);
  if (!i || (expectedContent !== undefined && i.content !== expectedContent)) return null;
  const notice = makeNotice(db, inputId);
  if (
    !notice ||
    notice.task.sourceSessionId !== sessionId ||
    workNoticeEnvelope(notice) !== i.content ||
    !currentWorkOwner(db, sessionId, notice.task.characterId) ||
    !db
      .prepare('SELECT 1 FROM team_work_tasks WHERE task_id=? AND delivery_closed=0')
      .get(notice.task.taskId)
  )
    return null;
  return notice;
}

// A terminal Work row and an unanswered original question serve as the durable outbox until capacity returns.
export function enqueueWorkNotices(db: DatabaseSync): string[] {
  const questions = db
    .prepare(
      pendingQuestions +
        ` AND NOT EXISTS(SELECT 1 FROM session_inputs i WHERE i.input_id=?||q.question_id)
      ORDER BY q.created_at,q.rowid`,
    )
    .all(Date.now(), teamWorkQuestionPrefix);
  const results = db
    .prepare(
      `SELECT t.task_id FROM team_work_tasks t LEFT JOIN runs r ON r.run_id=t.work_run_id
    WHERE t.delivery_closed=0 AND (t.launch_error IS NOT NULL OR (t.work_run_id IS NOT NULL AND coalesce(r.status,'interrupted')<>'running'))
    AND NOT EXISTS (SELECT 1 FROM session_inputs i WHERE i.input_id=?||t.task_id)
    ORDER BY coalesce(r.finished_at,t.updated_at),t.rowid`,
    )
    .all(teamWorkResultPrefix);
  const added = new Set<string>(),
    full = new Set<string>();
  for (const inputId of [
    ...questions.map((q) => teamWorkQuestionPrefix + q.question_id),
    ...results.map((t) => teamWorkResultPrefix + t.task_id),
  ]) {
    const notice = makeNotice(db, inputId);
    if (!notice) continue;
    const { sourceSessionId: sessionId, characterId } = notice.task;
    if (full.has(sessionId) || !currentWorkOwner(db, sessionId, characterId)) continue;
    if (
      enqueueSessionInput(
        db,
        { inputId, sessionId, requestKey: inputId, content: workNoticeEnvelope(notice) },
        Date.now(),
      )
    )
      added.add(sessionId);
    else full.add(sessionId);
  }
  return [...added];
}

export function closeUnavailableTeamWork(db: DatabaseSync) {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='team_work_tasks'").get()) return;
  const owners = db
    .prepare(
      'SELECT DISTINCT character_id,source_session_id FROM team_work_tasks WHERE delivery_closed=0',
    )
    .all();
  for (const { character_id: owner, source_session_id: session } of owners) {
    const sessionId = String(session);
    if (currentWorkOwner(db, sessionId, String(owner))) continue;
    const now = Date.now();
    db.prepare(
      `UPDATE team_work_tasks SET delivery_closed=1, updated_at=?,
      launch_error=CASE WHEN work_run_id IS NULL THEN coalesce(launch_error,'发起角色已离开') ELSE launch_error END
      WHERE source_session_id=? AND character_id=? AND delivery_closed=0`,
    ).run(now, sessionId, owner!);
    const removed = db
      .prepare(
        `UPDATE session_inputs SET state='deleted',updated_at=?,version=version+1
      WHERE session_id=? AND state='queued' AND input_id GLOB 'team-work:*'`,
      )
      .run(now, sessionId).changes;
    if (removed) afterInputRemoval(db, sessionId);
  }
}
