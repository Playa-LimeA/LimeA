-- 新增 Ask 工具与持久问题记录；历史迁移保持冻结。
PRAGMA defer_foreign_keys=ON;

-- 0019 的 image_context_omissions 以 tool_executions 为父表；重建父表前先备份子表，
-- 否则带有省略记录的旧库会在 DROP TABLE tool_executions 时触发外键失败。
CREATE TABLE image_context_omissions_backup AS SELECT * FROM image_context_omissions;
DROP TABLE image_context_omissions;

CREATE TABLE tool_executions_next (
  execution_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(run_id),
  step_id TEXT NOT NULL,
  call_id TEXT NOT NULL CHECK (length(call_id) BETWEEN 1 AND 192),
  message_id TEXT NOT NULL REFERENCES messages(message_id),
  part_id TEXT NOT NULL,
  ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
  name TEXT NOT NULL CHECK (name IN ('Read','ReadImage','Glob','Grep','Edit','Write','WebFetch','WebSearch','Skill','Ask','shell','job')),
  status TEXT NOT NULL CHECK (status IN ('input-streaming', 'queued', 'running', 'succeeded', 'failed', 'cancelled', 'unknown')),
  input_json TEXT CHECK (input_json IS NULL OR json_valid(input_json)),
  result_json TEXT CHECK (result_json IS NULL OR (json_valid(result_json) AND length(CAST(result_json AS BLOB)) <= 2097152)),
  error_code TEXT,
  created_at INTEGER NOT NULL,
  started_at INTEGER,
  finished_at INTEGER,
  error_message TEXT CHECK (error_message IS NULL OR length(error_message) <= 2048),
  FOREIGN KEY (step_id, run_id) REFERENCES model_steps(step_id, run_id),
  UNIQUE (run_id, step_id, call_id),
  UNIQUE (message_id, part_id),
  CHECK ((status = 'succeeded' AND result_json IS NOT NULL) OR (status <> 'succeeded' AND result_json IS NULL)),
  CHECK ((status IN ('input-streaming','queued','running') AND finished_at IS NULL) OR (status NOT IN ('input-streaming','queued','running') AND finished_at IS NOT NULL))
) STRICT;

CREATE TABLE message_parts_next (
  message_id TEXT NOT NULL REFERENCES messages(message_id),
  part_id TEXT NOT NULL CHECK (length(part_id) BETWEEN 1 AND 192),
  ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
  kind TEXT NOT NULL CHECK (kind IN ('text', 'reasoning', 'tool', 'search')),
  content TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('streaming', 'complete', 'cancelled', 'failed', 'truncated', 'interrupted')),
  started_at INTEGER NOT NULL CHECK (started_at >= 0),
  ended_at INTEGER CHECK (ended_at >= started_at),
  tool_execution_id TEXT REFERENCES tool_executions_next(execution_id),
  PRIMARY KEY (message_id, part_id),
  UNIQUE (message_id, ordinal),
  CHECK ((kind = 'tool' AND tool_execution_id IS NOT NULL) OR (kind <> 'tool' AND tool_execution_id IS NULL)),
  CHECK ((state = 'streaming' AND ended_at IS NULL) OR (state <> 'streaming' AND ended_at IS NOT NULL))
) STRICT;

CREATE TABLE tool_approvals_next (
  approval_id TEXT PRIMARY KEY,
  execution_id TEXT NOT NULL REFERENCES tool_executions_next(execution_id),
  path TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'file' CHECK (kind IN ('file','command','directory','domain')),
  access_mode TEXT NOT NULL DEFAULT 'read' CHECK (access_mode IN ('read','write')),
  input_json TEXT NOT NULL CHECK (json_valid(input_json)),
  status TEXT NOT NULL CHECK (status IN ('pending','approved','denied','expired')),
  automatic INTEGER NOT NULL CHECK (automatic IN (0,1)),
  created_at INTEGER NOT NULL,
  decided_at INTEGER,
  UNIQUE (execution_id,kind,path,access_mode)
) STRICT;

CREATE TABLE command_executions_next (
  execution_id TEXT PRIMARY KEY REFERENCES tool_executions_next(execution_id),
  session_id TEXT NOT NULL REFERENCES sessions(session_id),
  origin_run_id TEXT NOT NULL REFERENCES runs(run_id),
  job_id TEXT UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('prepared','running','stopping','exited','timed_out','stopped','failed','unknown')),
  cleanup_state TEXT NOT NULL CHECK (cleanup_state IN ('pending','verified','failed','unknown','not-required')),
  revision INTEGER NOT NULL CHECK (revision > 0),
  finished_at INTEGER,
  notification TEXT NOT NULL CHECK (notification IN ('none','pending','delivered','suppressed')),
  delivery_run_id TEXT REFERENCES runs(run_id),
  logs_cleared_at INTEGER,
  payload TEXT NOT NULL CHECK (json_valid(payload) AND length(CAST(payload AS BLOB)) <= 65536),
  CHECK (json_extract(payload,'$.executionId') = execution_id),
  CHECK (json_extract(payload,'$.sessionId') = session_id),
  CHECK (json_extract(payload,'$.originRunId') = origin_run_id),
  CHECK (json_extract(payload,'$.status') = status),
  CHECK (json_extract(payload,'$.jobId') IS job_id),
  CHECK (json_extract(payload,'$.revision') = revision),
  CHECK (json_extract(payload,'$.cleanupState') = cleanup_state)
) STRICT;

CREATE TABLE tool_execution_policies_next (
  execution_id TEXT PRIMARY KEY REFERENCES tool_executions_next(execution_id),
  permission_mode TEXT NOT NULL CHECK (permission_mode IN ('request','auto','full')),
  shell_snapshot TEXT CHECK (shell_snapshot IS NULL OR (json_valid(shell_snapshot) AND length(CAST(shell_snapshot AS BLOB)) <= 32768)),
  captured_at INTEGER NOT NULL CHECK (captured_at >= 0)
) STRICT;

INSERT INTO tool_executions_next SELECT * FROM tool_executions;
INSERT INTO message_parts_next SELECT * FROM message_parts;
INSERT INTO tool_approvals_next SELECT * FROM tool_approvals;
INSERT INTO command_executions_next SELECT * FROM command_executions;
INSERT INTO tool_execution_policies_next SELECT * FROM tool_execution_policies;

DROP TABLE message_parts;
DROP TABLE tool_approvals;
DROP TABLE command_executions;
DROP TABLE tool_execution_policies;
DROP TABLE tool_executions;

ALTER TABLE tool_executions_next RENAME TO tool_executions;
ALTER TABLE message_parts_next RENAME TO message_parts;
ALTER TABLE tool_approvals_next RENAME TO tool_approvals;
ALTER TABLE command_executions_next RENAME TO command_executions;
ALTER TABLE tool_execution_policies_next RENAME TO tool_execution_policies;

CREATE INDEX tools_run ON tool_executions(run_id, ordinal);
CREATE INDEX approvals_status ON tool_approvals(status, execution_id);
CREATE UNIQUE INDEX command_single_lease ON command_executions((1))
  WHERE status IN ('prepared','running','stopping','unknown') OR cleanup_state IN ('pending','failed','unknown');
CREATE INDEX commands_session ON command_executions(session_id, origin_run_id);
CREATE INDEX commands_notifications ON command_executions(notification, delivery_run_id);

CREATE TRIGGER tool_execution_policy_immutable BEFORE UPDATE ON tool_execution_policies
BEGIN SELECT RAISE(ABORT, 'tool-execution-policy-immutable'); END;

CREATE TABLE image_context_omissions (
  execution_id TEXT PRIMARY KEY REFERENCES tool_executions(execution_id),
  session_id TEXT NOT NULL REFERENCES sessions(session_id),
  omitted_by_run_id TEXT NOT NULL REFERENCES runs(run_id),
  reason TEXT NOT NULL CHECK (reason = 'request-budget'),
  created_at INTEGER NOT NULL CHECK (created_at >= 0)
) STRICT;
CREATE INDEX image_context_omissions_session ON image_context_omissions(session_id);
INSERT INTO image_context_omissions SELECT * FROM image_context_omissions_backup;
DROP TABLE image_context_omissions_backup;


CREATE UNIQUE INDEX tool_executions_execution_run ON tool_executions(execution_id, run_id);
CREATE TABLE tool_questions (
  question_id TEXT PRIMARY KEY,
  execution_id TEXT NOT NULL UNIQUE,
  run_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  questions_json TEXT NOT NULL CHECK (json_valid(questions_json)),
  timeout_ms INTEGER,
  deadline_at INTEGER,
  status TEXT NOT NULL CHECK (status IN ('pending','answered','timeout','expired','cancelled')),
  answers_json TEXT CHECK (answers_json IS NULL OR json_valid(answers_json)),
  created_at INTEGER NOT NULL,
  decided_at INTEGER,
  FOREIGN KEY (execution_id, run_id)
    REFERENCES tool_executions(execution_id, run_id) ON DELETE CASCADE,
  FOREIGN KEY (run_id, session_id) REFERENCES runs(run_id, session_id),
  CHECK ((timeout_ms IS NULL AND deadline_at IS NULL) OR
    (timeout_ms IS NOT NULL AND timeout_ms > 0 AND deadline_at IS NOT NULL AND
      deadline_at = created_at + timeout_ms)),
  CHECK ((status = 'pending' AND decided_at IS NULL AND answers_json IS NULL) OR
    (status <> 'pending' AND decided_at IS NOT NULL AND answers_json IS NOT NULL))
) STRICT;
CREATE INDEX tool_questions_status ON tool_questions(status, session_id);
