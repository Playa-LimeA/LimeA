-- 0008 已在用户库执行；审批范围与诊断字段只能追加迁移。
CREATE TABLE tool_approvals_next (
  approval_id TEXT PRIMARY KEY,
  execution_id TEXT NOT NULL REFERENCES tool_executions(execution_id),
  path TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'file' CHECK(kind IN ('file','command','directory','domain')),
  access_mode TEXT NOT NULL DEFAULT 'read' CHECK(access_mode IN ('read','write')),
  input_json TEXT NOT NULL CHECK (json_valid(input_json)),
  status TEXT NOT NULL CHECK (status IN ('pending','approved','denied','expired')),
  automatic INTEGER NOT NULL CHECK (automatic IN (0,1)),
  created_at INTEGER NOT NULL,
  decided_at INTEGER,
  UNIQUE(execution_id,kind,path,access_mode)
) STRICT;

INSERT INTO tool_approvals_next(
  approval_id,execution_id,path,kind,input_json,status,automatic,created_at,decided_at
) SELECT approval_id,execution_id,path,kind,input_json,status,automatic,created_at,decided_at
FROM tool_approvals;

DROP TABLE tool_approvals;
ALTER TABLE tool_approvals_next RENAME TO tool_approvals;
CREATE INDEX approvals_status ON tool_approvals(status,execution_id);

ALTER TABLE tool_executions ADD COLUMN error_message TEXT CHECK(error_message IS NULL OR length(error_message)<=2048);
