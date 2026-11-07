-- 保留 0061 已执行数据库，扩展明确拒绝和用户核对，不丢弃既有审计记录。
CREATE TABLE connection_writes_next (
  execution_id TEXT PRIMARY KEY REFERENCES tool_executions(execution_id),
  run_id TEXT NOT NULL REFERENCES runs(run_id),
  connection_id TEXT NOT NULL,
  generation INTEGER NOT NULL,
  request_hash TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('pending','completed','failed','unknown','resolved')),
  created_at INTEGER NOT NULL,
  error_code TEXT,
  resolved_at INTEGER
) STRICT;
INSERT INTO connection_writes_next(execution_id,run_id,connection_id,generation,request_hash,status,created_at,error_code)
  SELECT execution_id,run_id,connection_id,generation,request_hash,status,created_at,error_code FROM connection_writes;
DROP TABLE connection_writes;
ALTER TABLE connection_writes_next RENAME TO connection_writes;
CREATE INDEX connection_writes_unresolved ON connection_writes(status,created_at);
