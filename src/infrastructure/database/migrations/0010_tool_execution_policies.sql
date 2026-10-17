-- 逐工具保存实际策略；运行初始快照与已开始的命令保持不变。
CREATE TABLE tool_execution_policies (
  execution_id TEXT PRIMARY KEY REFERENCES tool_executions(execution_id),
  permission_mode TEXT NOT NULL CHECK (permission_mode IN ('request','auto','full')),
  shell_snapshot TEXT CHECK (shell_snapshot IS NULL OR (json_valid(shell_snapshot) AND length(CAST(shell_snapshot AS BLOB)) <= 32768)),
  captured_at INTEGER NOT NULL CHECK (captured_at >= 0)
) STRICT;
CREATE TRIGGER tool_execution_policy_immutable BEFORE UPDATE ON tool_execution_policies
BEGIN SELECT RAISE(ABORT, 'tool-execution-policy-immutable'); END;
