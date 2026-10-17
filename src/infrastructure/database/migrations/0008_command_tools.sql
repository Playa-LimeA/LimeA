-- 追加命令工具契约；复制旧记录后重建受约束表，不改历史迁移。
CREATE TABLE model_steps_next (
  step_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(run_id),
  ordinal INTEGER NOT NULL CHECK (ordinal BETWEEN 0 AND 24),
  status TEXT NOT NULL CHECK (status IN ('streaming', 'complete', 'interrupted')),
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  UNIQUE (run_id, ordinal),
  UNIQUE (step_id, run_id),
  CHECK ((status = 'streaming' AND finished_at IS NULL) OR (status <> 'streaming' AND finished_at IS NOT NULL))
) STRICT;
CREATE TABLE tool_executions_next (
  execution_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(run_id),
  step_id TEXT NOT NULL,
  call_id TEXT NOT NULL CHECK (length(call_id) BETWEEN 1 AND 192),
  message_id TEXT NOT NULL REFERENCES messages(message_id),
  part_id TEXT NOT NULL,
  ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
  name TEXT NOT NULL CHECK (name IN ('Read','shell','job')),
  status TEXT NOT NULL CHECK (status IN ('input-streaming', 'queued', 'running', 'succeeded', 'failed', 'cancelled', 'unknown')),
  input_json TEXT CHECK (input_json IS NULL OR json_valid(input_json)),
  result_json TEXT CHECK (result_json IS NULL OR (json_valid(result_json) AND length(CAST(result_json AS BLOB)) <= 2097152)),
  error_code TEXT,
  created_at INTEGER NOT NULL,
  started_at INTEGER,
  finished_at INTEGER,
  FOREIGN KEY (step_id, run_id) REFERENCES model_steps_next(step_id, run_id),
  UNIQUE (run_id, step_id, call_id),
  UNIQUE (message_id, part_id),
  CHECK ((status = 'succeeded' AND result_json IS NOT NULL) OR (status <> 'succeeded' AND result_json IS NULL)),
  CHECK ((status IN ('input-streaming','queued','running') AND finished_at IS NULL) OR (status NOT IN ('input-streaming','queued','running') AND finished_at IS NOT NULL))
) STRICT;

CREATE TABLE message_parts_next (
  message_id TEXT NOT NULL REFERENCES messages(message_id),
  part_id TEXT NOT NULL CHECK (length(part_id) BETWEEN 1 AND 192),
  ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
  kind TEXT NOT NULL CHECK (kind IN ('text', 'reasoning', 'tool')),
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
  kind TEXT NOT NULL DEFAULT 'file' CHECK(kind IN ('file','command','directory','domain')),
  input_json TEXT NOT NULL CHECK (json_valid(input_json)),
  status TEXT NOT NULL CHECK (status IN ('pending','approved','denied','expired')),
  automatic INTEGER NOT NULL CHECK (automatic IN (0,1)),
  created_at INTEGER NOT NULL,
  decided_at INTEGER,
  UNIQUE(execution_id)
) STRICT;

CREATE TABLE model_attempts_next (
  attempt_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(run_id),
  step_id TEXT NOT NULL,
  step_ordinal INTEGER NOT NULL CHECK (step_ordinal BETWEEN 0 AND 24),
  attempt INTEGER NOT NULL CHECK (attempt BETWEEN 1 AND 3),
  status TEXT NOT NULL CHECK (status IN ('requesting','succeeded','failed','cancelled','timeout','interrupted')),
  finished_at INTEGER,
  payload TEXT NOT NULL CHECK (json_valid(payload)),
  response_body TEXT,
  body_cleared_at INTEGER,
  UNIQUE (run_id, step_ordinal, attempt),
  UNIQUE (step_id, attempt),
  CHECK ((status = 'requesting' AND finished_at IS NULL) OR (status <> 'requesting' AND finished_at IS NOT NULL))
) STRICT;

CREATE TABLE model_retry_states_next (
  run_id TEXT PRIMARY KEY REFERENCES runs(run_id),
  step_id TEXT NOT NULL,
  attempt_id TEXT NOT NULL REFERENCES model_attempts_next(attempt_id),
  revision INTEGER NOT NULL CHECK (revision > 0),
  payload TEXT NOT NULL CHECK (json_valid(payload))
) STRICT;


INSERT INTO model_steps_next SELECT * FROM model_steps;
INSERT INTO tool_executions_next SELECT * FROM tool_executions;
INSERT INTO message_parts_next SELECT * FROM message_parts;
INSERT INTO tool_approvals_next(approval_id,execution_id,path,input_json,status,automatic,created_at,decided_at) SELECT approval_id,execution_id,path,input_json,status,automatic,created_at,decided_at FROM tool_approvals;
INSERT INTO model_attempts_next SELECT * FROM model_attempts;
INSERT INTO model_retry_states_next SELECT * FROM model_retry_states;
DROP TABLE message_parts;
DROP TABLE tool_approvals;
DROP TABLE tool_executions;
DROP TABLE model_steps;
DROP TABLE model_retry_states;
DROP TABLE model_attempts;
ALTER TABLE model_steps_next RENAME TO model_steps;
ALTER TABLE tool_executions_next RENAME TO tool_executions;
ALTER TABLE message_parts_next RENAME TO message_parts;
ALTER TABLE tool_approvals_next RENAME TO tool_approvals;
ALTER TABLE model_attempts_next RENAME TO model_attempts;
ALTER TABLE model_retry_states_next RENAME TO model_retry_states;

CREATE INDEX tools_run ON tool_executions(run_id,ordinal);
CREATE INDEX approvals_status ON tool_approvals(status,execution_id);
CREATE INDEX model_attempts_run ON model_attempts(run_id,step_ordinal,attempt);
CREATE INDEX model_attempts_bodies ON model_attempts(finished_at,attempt_id) WHERE response_body IS NOT NULL;

ALTER TABLE runs ADD COLUMN shell_snapshot TEXT CHECK(shell_snapshot IS NULL OR json_valid(shell_snapshot));
ALTER TABLE runs ADD COLUMN source TEXT NOT NULL DEFAULT 'user' CHECK(source IN ('user','command-notification'));
ALTER TABLE messages ADD COLUMN source TEXT NOT NULL DEFAULT 'user' CHECK(source IN ('user','command-notification'));

CREATE TABLE command_preferences(key TEXT PRIMARY KEY,value TEXT NOT NULL) STRICT;
INSERT INTO command_preferences VALUES('shell','auto');
CREATE TABLE command_executions(
 execution_id TEXT PRIMARY KEY REFERENCES tool_executions(execution_id),
 session_id TEXT NOT NULL REFERENCES sessions(session_id),
 origin_run_id TEXT NOT NULL REFERENCES runs(run_id),
 job_id TEXT UNIQUE,
 status TEXT NOT NULL CHECK(status IN ('prepared','running','stopping','exited','timed_out','stopped','failed','unknown')),
 cleanup_state TEXT NOT NULL CHECK(cleanup_state IN ('pending','verified','failed','unknown','not-required')),
 revision INTEGER NOT NULL CHECK(revision>0),
 finished_at INTEGER,
 notification TEXT NOT NULL CHECK(notification IN ('none','pending','delivered','suppressed')),
 delivery_run_id TEXT REFERENCES runs(run_id),
 logs_cleared_at INTEGER,
 payload TEXT NOT NULL CHECK(json_valid(payload) AND length(CAST(payload AS BLOB))<=65536),
 CHECK(json_extract(payload,'$.executionId')=execution_id),
 CHECK(json_extract(payload,'$.sessionId')=session_id),
 CHECK(json_extract(payload,'$.originRunId')=origin_run_id),
 CHECK(json_extract(payload,'$.status')=status),
 CHECK(json_extract(payload,'$.jobId') IS job_id),
 CHECK(json_extract(payload,'$.revision')=revision),
 CHECK(json_extract(payload,'$.cleanupState')=cleanup_state)
) STRICT;
CREATE UNIQUE INDEX command_single_lease ON command_executions((1))
 WHERE status IN ('prepared','running','stopping','unknown') OR cleanup_state IN ('pending','failed','unknown');
CREATE INDEX commands_session ON command_executions(session_id,origin_run_id);
CREATE INDEX commands_notifications ON command_executions(notification,delivery_run_id);
