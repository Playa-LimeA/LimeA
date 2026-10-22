import type { DatabaseSync } from 'node:sqlite';
import type { ToolExecution } from '../../harness/ports/tool-store.ts';
import { type ChatToolView } from '../../shared/contracts/tools/read.ts';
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
  return {
    ...record,
    ...(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='tool_questions'").get() &&
    db
      .prepare(
        "SELECT 1 FROM tool_questions q JOIN runs r ON r.run_id=q.run_id WHERE q.execution_id=? AND q.status='pending' AND r.status='running'",
      )
      .get(executionId)
      ? { questionPending: true }
      : {}),
    ...(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='tool_approvals'").get() &&
    db
      .prepare("SELECT 1 FROM tool_approvals WHERE execution_id=? AND status='pending'")
      .get(executionId)
      ? { approvalPending: true }
      : {}),
    ...(inputJson
      ? { input: parseToolInput(record.name as ToolName, JSON.parse(String(inputJson))) }
      : {}),
    result: resultJson
      ? parseToolResult(record.name as ToolName, JSON.parse(String(resultJson)))
      : null,
    ...(errorCode ? { errorCode: String(errorCode) } : {}),
    ...(errorMessage ? { errorMessage: String(errorMessage) } : {}),
  } as unknown as ToolExecution;
}
export function toolView(record: ToolExecution, inputText = ''): ChatToolView {
  const { runId: _run, messageId: _message, result, ...view } = record;
  const summary = result ? summarizeToolResult(result) : undefined;
  return { ...view, inputText, ...(summary ? { result: summary } : {}) };
}
export function settleToolRecords(db: DatabaseSync, runId: string): void {
  if (db.prepare("SELECT 1 FROM sqlite_schema WHERE name='tool_questions'").get()) {
    db.prepare(
      "UPDATE tool_questions SET status='cancelled',answers_json='[]',decided_at=? WHERE run_id=? AND status='pending'",
    ).run(Date.now(), runId);
    db.prepare(
      "UPDATE tool_executions SET status='cancelled',error_code='ask-cancelled',finished_at=? WHERE run_id=? AND name='Ask' AND status IN ('input-streaming','queued','running')",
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
