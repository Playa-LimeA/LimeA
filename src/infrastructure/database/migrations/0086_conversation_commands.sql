CREATE TABLE conversation_commands (
  request_key TEXT PRIMARY KEY,
  source_session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE,
  command TEXT NOT NULL CHECK(command IN ('compact','branch','side-chat')),
  content TEXT NOT NULL,
  reasoning_level TEXT,
  parameters_hash TEXT NOT NULL,
  anchor_message_id TEXT,
  through_sequence INTEGER,
  target_session_id TEXT NOT NULL,
  target_run_id TEXT,
  attempt INTEGER NOT NULL DEFAULT 1 CHECK(attempt > 0),
  stage TEXT NOT NULL CHECK(stage IN ('accepted','target-prepared','run-bound','completed','failed','cancelled','interrupted')),
  cancel_requested_at INTEGER,
  cancel_reason TEXT,
  body_dispatched INTEGER NOT NULL DEFAULT 0 CHECK(body_dispatched IN (0,1)),
  compaction_through_sequence INTEGER,
  compaction_completed INTEGER NOT NULL DEFAULT 0 CHECK(compaction_completed IN (0,1)),
  result TEXT,
  error_code TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;
CREATE INDEX conversation_commands_source ON conversation_commands(source_session_id,created_at);
CREATE TABLE conversation_command_attempts (
  request_key TEXT NOT NULL REFERENCES conversation_commands(request_key) ON DELETE CASCADE,
  attempt INTEGER NOT NULL CHECK(attempt > 0),
  run_request_key TEXT NOT NULL UNIQUE,
  run_id TEXT UNIQUE REFERENCES runs(run_id),
  PRIMARY KEY(request_key,attempt)
) STRICT;
-- Message metadata is also copied into branches as a read-only snapshot; it deliberately
-- does not reference a command receipt, whose execution ownership stays with its source.
CREATE TABLE conversation_command_messages (
  message_id TEXT PRIMARY KEY REFERENCES messages(message_id) ON DELETE CASCADE,
  request_key TEXT NOT NULL,
  command TEXT NOT NULL CHECK(command IN ('compact','branch','side-chat')),
  model_visible INTEGER NOT NULL CHECK(model_visible IN (0,1))
) STRICT;
