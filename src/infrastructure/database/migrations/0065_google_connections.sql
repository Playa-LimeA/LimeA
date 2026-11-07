CREATE TABLE google_connection_state (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  payload TEXT NOT NULL CHECK (json_valid(payload) AND length(CAST(payload AS BLOB)) <= 1048576)
);

CREATE TABLE google_connection_run_bindings (
  run_id TEXT PRIMARY KEY REFERENCES runs(run_id) ON DELETE CASCADE,
  payload TEXT NOT NULL CHECK (json_valid(payload))
);
ALTER TABLE connection_writes ADD COLUMN registration TEXT NOT NULL DEFAULT 'notion' CHECK(registration IN ('notion','google'));
