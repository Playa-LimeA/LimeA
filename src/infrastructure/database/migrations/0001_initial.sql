-- 发布后冻结。业务变更追加新迁移，不修改本文件。
CREATE TABLE sessions (
  session_id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  preview TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  next_sequence INTEGER NOT NULL DEFAULT 1 CHECK (next_sequence >= 1)
) STRICT;
CREATE INDEX sessions_recent ON sessions(updated_at DESC, session_id DESC);

CREATE TABLE runs (
  run_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(session_id),
  request_key TEXT NOT NULL,
  input_message_id TEXT NOT NULL,
  output_message_id TEXT NOT NULL,
  model_ref TEXT,
  status TEXT NOT NULL CHECK (status IN ('running', 'completed', 'cancelled', 'failed', 'interrupted')),
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  error_code TEXT,
  UNIQUE (session_id, request_key),
  UNIQUE (run_id, session_id),
  CHECK (input_message_id <> output_message_id),
  CHECK ((status = 'running' AND finished_at IS NULL) OR (status <> 'running' AND finished_at IS NOT NULL)),
  FOREIGN KEY (input_message_id, run_id, session_id) REFERENCES messages(message_id, run_id, session_id) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (output_message_id, run_id, session_id) REFERENCES messages(message_id, run_id, session_id) DEFERRABLE INITIALLY DEFERRED
) STRICT;
CREATE INDEX runs_session ON runs(session_id, started_at DESC, run_id DESC);
CREATE UNIQUE INDEX runs_one_active ON runs(session_id) WHERE status = 'running';

CREATE TABLE messages (
  message_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(session_id),
  run_id TEXT NOT NULL,
  sequence INTEGER NOT NULL CHECK (sequence >= 1),
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  status TEXT NOT NULL CHECK (status IN ('partial', 'complete', 'interrupted')),
  revision INTEGER NOT NULL DEFAULT 0 CHECK (revision >= 0),
  content TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (session_id, sequence),
  UNIQUE (message_id, run_id, session_id),
  FOREIGN KEY (run_id, session_id) REFERENCES runs(run_id, session_id)
) STRICT;
CREATE INDEX messages_history ON messages(session_id, sequence DESC, message_id DESC);
