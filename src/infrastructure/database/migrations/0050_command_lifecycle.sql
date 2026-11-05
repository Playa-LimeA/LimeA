-- Admission now reserves bounded capacity in prepareCommand's write transaction.
DROP INDEX command_single_lease;
CREATE TABLE command_result_deliveries (
  execution_id TEXT NOT NULL REFERENCES command_executions(execution_id) ON DELETE CASCADE,
  result_version TEXT NOT NULL,
  run_id TEXT NOT NULL REFERENCES runs(run_id) ON DELETE CASCADE,
  source TEXT NOT NULL CHECK(source IN ('tool','observation')),
  tool_execution_id TEXT,
  step_id TEXT,
  before_part_ordinal INTEGER,
  payload TEXT NOT NULL CHECK(json_valid(payload)),
  created_at INTEGER NOT NULL,
  PRIMARY KEY(execution_id,result_version,run_id)
);
CREATE INDEX command_deliveries_run ON command_result_deliveries(run_id,created_at);
CREATE TABLE command_policy_changes (
  request_id TEXT PRIMARY KEY,
  execution_id TEXT NOT NULL REFERENCES command_executions(execution_id) ON DELETE CASCADE,
  actor TEXT NOT NULL CHECK(actor IN ('user','model')),
  reason TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE command_run_state (
  run_id TEXT PRIMARY KEY REFERENCES runs(run_id) ON DELETE CASCADE,
  waiting INTEGER NOT NULL DEFAULT 0 CHECK(waiting IN (0,1)),
  inbox_closed INTEGER NOT NULL DEFAULT 0 CHECK(inbox_closed IN (0,1))
);
CREATE TABLE command_run_inputs (
  request_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(run_id) ON DELETE CASCADE,
  content TEXT NOT NULL,
  step_id TEXT,
  before_part_ordinal INTEGER,
  created_at INTEGER NOT NULL
);
CREATE TABLE command_followups (
  request_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE,
  origin_run_id TEXT NOT NULL REFERENCES runs(run_id) ON DELETE CASCADE,
  execution_ids TEXT NOT NULL CHECK(json_valid(execution_ids)),
  content TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
UPDATE command_executions SET notification='suppressed',
 payload=json_set(payload,'$.notification','suppressed','$.revision',revision+1),revision=revision+1
 WHERE notification='pending';
