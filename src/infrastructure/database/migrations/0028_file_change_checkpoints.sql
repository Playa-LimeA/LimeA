-- 记录 Edit / Write 的文件改动快照与整轮撤销；发布后冻结。
-- 依赖 0024_ask 新建的 tool_executions_execution_run 唯一索引。

CREATE TABLE file_content_blobs (
  sha256 TEXT PRIMARY KEY,
  content BLOB NOT NULL,
  size_bytes INTEGER NOT NULL CHECK (size_bytes BETWEEN 0 AND 262144),
  ref_count INTEGER NOT NULL DEFAULT 0 CHECK (ref_count >= 0),
  created_at INTEGER NOT NULL,
  CHECK (length(content) = size_bytes)
) STRICT;
CREATE INDEX file_blobs_orphans ON file_content_blobs(ref_count) WHERE ref_count = 0;

CREATE TABLE file_change_snapshots (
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
  FOREIGN KEY (execution_id, run_id) REFERENCES tool_executions(execution_id, run_id),
  CHECK (existed_before = 1 OR before_sha IS NULL),
  CHECK (existed_before = 0 OR before_sha IS NOT NULL)
) STRICT;
CREATE INDEX file_changes_run ON file_change_snapshots(run_id, created_at);
CREATE INDEX file_changes_session ON file_change_snapshots(session_id, created_at DESC);
CREATE INDEX file_changes_intent ON file_change_snapshots(state) WHERE state = 'intent';

CREATE TABLE file_change_rewinds (
  rewind_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','applied','failed','unknown')),
  reason TEXT,
  plan_json TEXT NOT NULL CHECK (json_valid(plan_json) AND length(CAST(plan_json AS BLOB)) <= 65536),
  created_at INTEGER NOT NULL,
  finished_at INTEGER,
  UNIQUE (rewind_id, session_id),
  FOREIGN KEY (run_id, session_id) REFERENCES runs(run_id, session_id),
  CHECK ((status = 'pending' AND finished_at IS NULL) OR (status <> 'pending' AND finished_at IS NOT NULL))
) STRICT;
CREATE UNIQUE INDEX rewinds_one_pending ON file_change_rewinds(session_id) WHERE status = 'pending';
CREATE UNIQUE INDEX rewinds_one_applied ON file_change_rewinds(run_id)
  WHERE status IN ('pending','applied','unknown');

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
