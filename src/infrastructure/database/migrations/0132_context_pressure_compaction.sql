-- 压力裁剪标记只控制模型视图，不改写 tool_executions 原始结果。
CREATE TABLE tool_result_model_prunes (
  execution_id TEXT PRIMARY KEY REFERENCES tool_executions(execution_id),
  session_id TEXT NOT NULL REFERENCES sessions(session_id),
  policy_version INTEGER NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;

CREATE INDEX tool_result_model_prunes_session ON tool_result_model_prunes(session_id);

-- 运行内已结束步骤的压缩检查点；每个运行只保留最新累计检查点。
CREATE TABLE run_step_checkpoints (
  run_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  through_part_ordinal INTEGER NOT NULL CHECK (through_part_ordinal >= 0),
  summary TEXT NOT NULL CHECK (length(summary) > 0),
  policy_version INTEGER NOT NULL,
  attempt_id TEXT,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (run_id, session_id) REFERENCES runs(run_id, session_id),
  FOREIGN KEY (attempt_id, session_id) REFERENCES context_compaction_attempts(attempt_id, session_id)
) STRICT;
