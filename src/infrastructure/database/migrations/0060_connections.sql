CREATE TABLE connection_state (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  payload TEXT NOT NULL CHECK (json_valid(payload) AND length(CAST(payload AS BLOB)) <= 1048576)
);

CREATE TABLE connection_run_bindings (
  run_id TEXT PRIMARY KEY REFERENCES runs(run_id) ON DELETE CASCADE,
  payload TEXT NOT NULL CHECK (json_valid(payload))
);
CREATE TABLE connection_reads (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(run_id) ON DELETE CASCADE,
  execution_id TEXT NOT NULL,
  connection_id TEXT NOT NULL,
  generation INTEGER NOT NULL,
  operation TEXT NOT NULL CHECK(operation IN ('search','page','children')),
  status TEXT NOT NULL CHECK(status IN ('pending','completed','failed','unknown')),
  created_at INTEGER NOT NULL,
  error_code TEXT
);
CREATE INDEX connection_reads_run ON connection_reads(run_id);
