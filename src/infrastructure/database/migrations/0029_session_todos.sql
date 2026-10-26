-- 新增 Todo 工具与会话待办快照；发布后冻结。
--
-- tool_executions.name 是带枚举 CHECK 的列，SQLite 改不了 CHECK，只能整表重建；
-- 重建父表会牵动所有以它为父表的子表，这里按 0024_ask 的套路逐个备份 → 重建 → 回灌。
-- 与 0024 相比多出来的子表是 0024 之后新建的 tool_questions 和 file_change_snapshots
-- （后者还有一个子表 file_change_rewind_items），漏掉任何一张都会在 DROP 时被外键拦住。
PRAGMA defer_foreign_keys=ON;

-- 1. 备份会被 DROP 牵连的子表。顺序是先子后父：file_change_rewind_items 引用
--    file_change_snapshots，必须先把前者搬走。
CREATE TABLE image_context_omissions_backup AS SELECT * FROM image_context_omissions;
CREATE TABLE tool_questions_backup AS SELECT * FROM tool_questions;
CREATE TABLE file_change_rewind_items_backup AS SELECT * FROM file_change_rewind_items;
CREATE TABLE file_change_snapshots_backup AS SELECT * FROM file_change_snapshots;

-- 2. 建 next 表：父表在内的一整套，外键全部指向 next。
CREATE TABLE tool_executions_next (
  execution_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(run_id),
  step_id TEXT NOT NULL,
  call_id TEXT NOT NULL CHECK (length(call_id) BETWEEN 1 AND 192),
  message_id TEXT NOT NULL REFERENCES messages(message_id),
  part_id TEXT NOT NULL,
  ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
  name TEXT NOT NULL CHECK (name IN ('Read','ReadImage','Glob','Grep','Edit','Write','WebFetch','WebSearch','Skill','Ask','shell','job','Todo')),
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

-- 复合外键 (execution_id, run_id) 需要父表上有唯一索引，否则灌数据时会报
-- "foreign key mismatch"。正式名字 tool_executions_execution_run 还被旧表占着，
-- 先用临时名字建在 next 表上，改名后删掉临时索引、再用正式名字重建。
CREATE UNIQUE INDEX tool_executions_execution_run_pending ON tool_executions_next(execution_id, run_id);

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

CREATE TABLE file_change_snapshots_next (
  change_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  execution_id TEXT NOT NULL,
  workspace_root TEXT NOT NULL,
  path TEXT NOT NULL,
  absolute_path TEXT NOT NULL,
  existed_before INTEGER NOT NULL CHECK (existed_before IN (0,1)),
  before_sha TEXT,
  after_sha TEXT NOT NULL,
  before_blob TEXT REFERENCES file_content_blobs(sha256),
  after_blob TEXT REFERENCES file_content_blobs(sha256),
  write_added INTEGER NOT NULL DEFAULT 0 CHECK (write_added >= 0),
  write_deleted INTEGER NOT NULL DEFAULT 0 CHECK (write_deleted >= 0),
  state TEXT NOT NULL CHECK (state IN ('intent','committed','abandoned','unknown')),
  created_at INTEGER NOT NULL,
  committed_at INTEGER,
  UNIQUE (change_id, session_id),
  UNIQUE (execution_id, absolute_path),
  FOREIGN KEY (run_id, session_id) REFERENCES runs(run_id, session_id),
  FOREIGN KEY (message_id, run_id, session_id) REFERENCES messages(message_id, run_id, session_id),
  FOREIGN KEY (execution_id, run_id) REFERENCES tool_executions_next(execution_id, run_id),
  CHECK (existed_before = 1 OR before_sha IS NULL),
  CHECK (existed_before = 0 OR before_sha IS NOT NULL)
) STRICT;

-- 3. 灌数据。列顺序与上面 DDL 完全一致，所以可以用 SELECT *。
INSERT INTO tool_executions_next SELECT * FROM tool_executions;
INSERT INTO message_parts_next SELECT * FROM message_parts;
INSERT INTO tool_approvals_next SELECT * FROM tool_approvals;
INSERT INTO command_executions_next SELECT * FROM command_executions;
INSERT INTO tool_execution_policies_next SELECT * FROM tool_execution_policies;
INSERT INTO file_change_snapshots_next SELECT * FROM file_change_snapshots;

-- 4. 拆旧表（先子后父）。
DROP TABLE file_change_rewind_items;
DROP TABLE file_change_snapshots;
DROP TABLE message_parts;
DROP TABLE tool_approvals;
DROP TABLE command_executions;
DROP TABLE tool_execution_policies;
DROP TABLE image_context_omissions;
DROP TABLE tool_questions;
DROP TABLE tool_executions;

-- 5. 改名。
ALTER TABLE tool_executions_next RENAME TO tool_executions;
ALTER TABLE message_parts_next RENAME TO message_parts;
ALTER TABLE tool_approvals_next RENAME TO tool_approvals;
ALTER TABLE command_executions_next RENAME TO command_executions;
ALTER TABLE tool_execution_policies_next RENAME TO tool_execution_policies;
ALTER TABLE file_change_snapshots_next RENAME TO file_change_snapshots;

-- 6. 索引与触发器。tool_executions_execution_run 必须在重建 tool_questions、
--    file_change_snapshots 之前就位，它们的复合外键指着这个唯一索引。
DROP INDEX tool_executions_execution_run_pending;
CREATE UNIQUE INDEX tool_executions_execution_run ON tool_executions(execution_id, run_id);
CREATE INDEX tools_run ON tool_executions(run_id, ordinal);
CREATE INDEX approvals_status ON tool_approvals(status, execution_id);
CREATE UNIQUE INDEX command_single_lease ON command_executions((1))
  WHERE status IN ('prepared','running','stopping','unknown') OR cleanup_state IN ('pending','failed','unknown');
CREATE INDEX commands_session ON command_executions(session_id, origin_run_id);
CREATE INDEX commands_notifications ON command_executions(notification, delivery_run_id);
CREATE TRIGGER tool_execution_policy_immutable BEFORE UPDATE ON tool_execution_policies
BEGIN SELECT RAISE(ABORT, 'tool-execution-policy-immutable'); END;
CREATE INDEX file_changes_run ON file_change_snapshots(run_id, created_at);
CREATE INDEX file_changes_session ON file_change_snapshots(session_id, created_at DESC);
CREATE INDEX file_changes_intent ON file_change_snapshots(state) WHERE state = 'intent';

-- 7. 重建被 DROP 的子表并回灌。
CREATE TABLE image_context_omissions (
  execution_id TEXT PRIMARY KEY REFERENCES tool_executions(execution_id),
  session_id TEXT NOT NULL REFERENCES sessions(session_id),
  omitted_by_run_id TEXT NOT NULL REFERENCES runs(run_id),
  reason TEXT NOT NULL CHECK (reason = 'request-budget'),
  created_at INTEGER NOT NULL CHECK (created_at >= 0)
) STRICT;
CREATE INDEX image_context_omissions_session ON image_context_omissions(session_id);
INSERT INTO image_context_omissions (execution_id, session_id, omitted_by_run_id, reason, created_at)
  SELECT execution_id, session_id, omitted_by_run_id, reason, created_at FROM image_context_omissions_backup;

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
INSERT INTO tool_questions (question_id, execution_id, run_id, session_id, questions_json, timeout_ms, deadline_at, status, answers_json, created_at, decided_at)
  SELECT question_id, execution_id, run_id, session_id, questions_json, timeout_ms, deadline_at, status, answers_json, created_at, decided_at FROM tool_questions_backup;

CREATE TABLE file_change_rewind_items (
  rewind_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  change_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('restore','delete')),
  expected_sha TEXT,
  journal_sha TEXT,
  journal_blob TEXT REFERENCES file_content_blobs(sha256),
  result TEXT NOT NULL CHECK (result IN ('pending','restored','deleted','skipped','failed','unknown')),
  PRIMARY KEY (rewind_id, change_id),
  FOREIGN KEY (rewind_id, session_id) REFERENCES file_change_rewinds(rewind_id, session_id),
  FOREIGN KEY (change_id, session_id) REFERENCES file_change_snapshots(change_id, session_id)
) STRICT;
INSERT INTO file_change_rewind_items (rewind_id, session_id, change_id, action, expected_sha, journal_sha, journal_blob, result)
  SELECT rewind_id, session_id, change_id, action, expected_sha, journal_sha, journal_blob, result FROM file_change_rewind_items_backup;

-- 8. 会话待办快照：整表替换，位置即顺序。
--    ordinal 用 0 基；content 上限与工具契约一致（500 字符）。
CREATE TABLE session_todos (
  session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE,
  ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
  content TEXT NOT NULL CHECK (length(content) BETWEEN 1 AND 500),
  state TEXT NOT NULL CHECK (state IN ('pending','active','done')),
  updated_at INTEGER NOT NULL CHECK (updated_at >= 0),
  PRIMARY KEY (session_id, ordinal)
) STRICT;

-- 9. 清理备份。
DROP TABLE image_context_omissions_backup;
DROP TABLE tool_questions_backup;
DROP TABLE file_change_rewind_items_backup;
DROP TABLE file_change_snapshots_backup;
