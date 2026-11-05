-- The first executed 0050 kept command_single_lease and lacked command_followups.
-- Reconcile both known versions without rewriting their original ledger entries.
DROP INDEX IF EXISTS command_single_lease;
CREATE TABLE IF NOT EXISTS command_followups (
  request_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE,
  origin_run_id TEXT NOT NULL REFERENCES runs(run_id) ON DELETE CASCADE,
  execution_ids TEXT NOT NULL CHECK(json_valid(execution_ids)),
  content TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
