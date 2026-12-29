import {
  askAnswerSourcesSchema,
  readSavedAskAnswers,
  savedAskResult,
} from '../../shared/contracts/tools/ask.ts';
import { settleGeneratedImages } from './image-generation.ts';
import { settleMcpCalls } from './mcp.ts';
import type { DatabaseSync } from 'node:sqlite';
import type { ToolExecution } from '../../harness/ports/tool-store.ts';
import { type ChatToolView } from '../../shared/contracts/tools/read.ts';
import {
  popQuizGradesSchema,
  type PopQuizInput,
  type PopQuizGrade,
} from '../../shared/contracts/tools/pop-quiz.ts';
import {
  parseToolInput,
  parseToolResult,
  summarizeToolResult,
  type ToolName,
} from '../../shared/contracts/tools/tool.ts';

export function readToolExecution(db: DatabaseSync, executionId: string): ToolExecution | null {
  const extended = db
    .prepare('PRAGMA table_info(tool_executions)')
    .all()
    .some((row) => row['name'] === 'error_message');
  const row = db
    .prepare(
      `SELECT ${extended ? 'error_message AS errorMessage,' : ''}execution_id AS executionId, run_id AS runId, message_id AS messageId, step_id AS stepId, call_id AS callId, name, status, input_json AS inputJson, result_json AS resultJson, error_code AS errorCode, started_at AS startedAt, finished_at AS finishedAt FROM tool_executions WHERE execution_id = ?`,
    )
    .get(executionId);
  if (!row) return null;
  const { inputJson, resultJson, errorCode, errorMessage, ...record } = row;
  const input = inputJson
    ? parseToolInput(record.name as ToolName, JSON.parse(String(inputJson)))
    : undefined;
  const quizInput = record.name === 'PopQuiz' ? (input as PopQuizInput | undefined) : undefined;
  let savedQuizGrades: PopQuizGrade[] | undefined;
  if (
    !resultJson &&
    quizInput?.action === 'grade' &&
    db
      .prepare('PRAGMA table_info(tool_questions)')
      .all()
      .some((column) => column['name'] === 'quiz_grades_json')
  ) {
    const quiz = db
      .prepare(
        "SELECT quiz_grades_json FROM tool_questions WHERE question_id=? AND run_id=? AND status='answered'",
      )
      .get(quizInput.quizId!, String(record.runId));
    if (quiz?.['quiz_grades_json'] != null) {
      const grades = popQuizGradesSchema.parse(JSON.parse(String(quiz['quiz_grades_json'])));
      // 失败或未保存的模型输入不能冒充结果；必须逐题匹配同一运行已保存的批改。
      if (
        grades.length === quizInput.grades!.length &&
        grades.every(
          (grade) =>
            JSON.stringify(grade) ===
            JSON.stringify(quizInput.grades!.find((value) => value.id === grade.id)),
        )
      )
        savedQuizGrades = grades;
    }
  }
  const approval = db.prepare("SELECT 1 FROM sqlite_schema WHERE name='tool_approvals'").get()
    ? db
        .prepare(
          `SELECT status,automatic,${extended ? 'kind' : 'NULL AS kind'} FROM tool_approvals WHERE execution_id=? ORDER BY (status='pending') DESC, created_at DESC LIMIT 1`,
        )
        .get(executionId)
    : undefined;
  const question = db.prepare("SELECT 1 FROM sqlite_schema WHERE name='tool_questions'").get()
    ? db
        .prepare(
          'SELECT q.status,q.answers_json,r.status AS run_status FROM tool_questions q JOIN runs r ON r.run_id=q.run_id WHERE q.execution_id=? AND q.run_id=?',
        )
        .get(executionId, String(record.runId))
    : undefined;
  const retainedAskResult =
    record.name === 'Ask' &&
    !resultJson &&
    question &&
    (question['status'] === 'answered' || question['status'] === 'timeout')
      ? savedAskResult(
          question['status'],
          readSavedAskAnswers(String(question['answers_json'])),
          question['status'] === 'answered' ? readDelegatedAskSources(db, executionId) : undefined,
        )
      : undefined;
  return {
    ...record,
    ...(retainedAskResult ? { savedAskResult: retainedAskResult } : {}),
    ...(savedQuizGrades ? { savedQuizGrades } : {}),
    ...(question?.['status'] === 'pending' && question['run_status'] === 'running'
      ? { questionPending: true }
      : {}),
    ...(approval?.['status'] === 'pending' ? { approvalPending: true } : {}),
    ...(approval?.['kind'] === 'connection-write' &&
    !approval['automatic'] &&
    (approval['status'] === 'approved' || approval['status'] === 'denied')
      ? { pluginDecision: approval['status'] }
      : {}),
    ...(input ? { input } : {}),
    result: resultJson
      ? parseToolResult(record.name as ToolName, JSON.parse(String(resultJson)))
      : null,
    ...(errorCode ? { errorCode: String(errorCode) } : {}),
    ...(errorMessage ? { errorMessage: String(errorMessage) } : {}),
  } as unknown as ToolExecution;
}

function readDelegatedAskSources(db: DatabaseSync, executionId: string) {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='team_work_questions'").get())
    return undefined;
  const row = db
    .prepare(
      `SELECT tw.answer_sources_json
       FROM team_work_questions tw JOIN tool_questions q ON q.question_id=tw.parent_question_id
       WHERE q.execution_id=?`,
    )
    .get(executionId);
  return typeof row?.answer_sources_json === 'string'
    ? askAnswerSourcesSchema.parse(JSON.parse(row.answer_sources_json))
    : undefined;
}
export function toolView(record: ToolExecution, inputText = ''): ChatToolView {
  const { runId: _run, messageId: _message, result, ...view } = record;
  const summary = result ? summarizeToolResult(result) : undefined;
  return { ...view, inputText, ...(summary ? { result: summary } : {}) };
}
export function settleToolRecords(db: DatabaseSync, runId: string): void {
  settleGeneratedImages(db, runId);
  settleMcpCalls(db, runId);
  if (db.prepare("SELECT 1 FROM sqlite_schema WHERE name='computer_actions'").get())
    db.prepare(
      "UPDATE computer_actions SET status='unknown' WHERE run_id=? AND status IN ('pending','responded')",
    ).run(runId);
  if (db.prepare("SELECT 1 FROM sqlite_schema WHERE name='tool_questions'").get()) {
    db.prepare(
      "UPDATE tool_questions SET status='cancelled',answers_json='[]',decided_at=? WHERE run_id=? AND status='pending'",
    ).run(Date.now(), runId);
    db.prepare(
      "UPDATE tool_executions SET status='cancelled',error_code='ask-cancelled',finished_at=? WHERE run_id=? AND name IN ('Ask','PopQuiz') AND status IN ('input-streaming','queued','running')",
    ).run(Date.now(), runId);
  }
  if (db.prepare("SELECT 1 FROM sqlite_schema WHERE name='tool_approvals'").get()) {
    db.prepare(
      "UPDATE tool_executions SET status='cancelled',error_code='read-cancelled',finished_at=? WHERE run_id=? AND status='running' AND execution_id IN (SELECT execution_id FROM tool_approvals WHERE status='pending')",
    ).run(Date.now(), runId);
    db.prepare(
      "UPDATE tool_approvals SET status='expired',decided_at=? WHERE status='pending' AND execution_id IN (SELECT execution_id FROM tool_executions WHERE run_id=?)",
    ).run(Date.now(), runId);
  }
  const now = Date.now();
  db.prepare(
    "UPDATE model_steps SET status = 'interrupted', finished_at = ? WHERE run_id = ? AND status = 'streaming'",
  ).run(now, runId);
  db.prepare(
    "UPDATE tool_executions SET status = CASE WHEN status = 'running' THEN 'unknown' ELSE 'cancelled' END, error_code = CASE WHEN status = 'running' THEN 'tool-result-unknown' ELSE 'read-cancelled' END, finished_at = ? WHERE run_id = ? AND status IN ('input-streaming','queued','running')",
  ).run(now, runId);
}
