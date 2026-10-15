-- 发布后冻结。审批沿用 SDK 请求与响应形状，实际执行仍归 Harness。
CREATE TABLE tool_approvals (
  approval_id TEXT PRIMARY KEY,
  execution_id TEXT NOT NULL REFERENCES tool_executions(execution_id),
  path TEXT NOT NULL,
  input_json TEXT NOT NULL CHECK (json_valid(input_json)),
  status TEXT NOT NULL CHECK (status IN ('pending','approved','denied','expired')),
  automatic INTEGER NOT NULL CHECK (automatic IN (0,1)),
  created_at INTEGER NOT NULL,
  decided_at INTEGER,
  UNIQUE(execution_id)
) STRICT;
CREATE INDEX approvals_status ON tool_approvals(status,execution_id);
