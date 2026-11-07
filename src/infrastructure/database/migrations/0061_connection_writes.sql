CREATE TABLE tool_approvals_next (
  approval_id TEXT PRIMARY KEY,
  execution_id TEXT NOT NULL REFERENCES tool_executions(execution_id),
  path TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'file' CHECK (kind IN ('file','command','directory','domain','browser','knowledge-base','connection-write')),
  access_mode TEXT NOT NULL DEFAULT 'read' CHECK (access_mode IN ('read','write')),
  input_json TEXT NOT NULL CHECK (json_valid(input_json)),
  status TEXT NOT NULL CHECK (status IN ('pending','approved','denied','expired')),
  automatic INTEGER NOT NULL CHECK (automatic IN (0,1)),
  created_at INTEGER NOT NULL,
  decided_at INTEGER,
  UNIQUE (execution_id,kind,path,access_mode)
) STRICT;
INSERT INTO tool_approvals_next SELECT * FROM tool_approvals;
DROP TABLE tool_approvals;
ALTER TABLE tool_approvals_next RENAME TO tool_approvals;
CREATE INDEX approvals_status ON tool_approvals(status,execution_id);

CREATE TABLE connection_writes (
  execution_id TEXT PRIMARY KEY REFERENCES tool_executions(execution_id),
  run_id TEXT NOT NULL REFERENCES runs(run_id),
  connection_id TEXT NOT NULL,
  generation INTEGER NOT NULL,
  request_hash TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('pending','completed','unknown')),
  created_at INTEGER NOT NULL,
  error_code TEXT
) STRICT;
CREATE INDEX connection_writes_run_hash ON connection_writes(run_id,request_hash,status);
