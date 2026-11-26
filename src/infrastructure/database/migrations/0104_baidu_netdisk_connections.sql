CREATE TABLE baidu_netdisk_connection_state (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  payload TEXT NOT NULL CHECK (json_valid(payload) AND length(CAST(payload AS BLOB)) <= 1048576)
);
CREATE TABLE baidu_netdisk_connection_run_bindings (
  run_id TEXT PRIMARY KEY REFERENCES runs(run_id) ON DELETE CASCADE,
  payload TEXT NOT NULL CHECK (json_valid(payload))
);

-- Preserve existing audit rows while admitting Baidu Netdisk as a distinct provider.
CREATE TABLE connection_writes_next (
  execution_id TEXT PRIMARY KEY REFERENCES tool_executions(execution_id),
  run_id TEXT NOT NULL REFERENCES runs(run_id),
  connection_id TEXT NOT NULL,
  generation INTEGER NOT NULL,
  request_hash TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('pending','completed','failed','unknown','resolved')),
  created_at INTEGER NOT NULL,
  error_code TEXT,
  resolved_at INTEGER,
  workspace_id TEXT,
  workspace_name TEXT,
  registration TEXT NOT NULL DEFAULT 'notion' CHECK(registration IN ('notion','google','github','todoist','dida365','baidu-netdisk'))
) STRICT;
INSERT INTO connection_writes_next SELECT * FROM connection_writes;
DROP TABLE connection_writes;
ALTER TABLE connection_writes_next RENAME TO connection_writes;
CREATE INDEX connection_writes_unresolved ON connection_writes(status,created_at);
