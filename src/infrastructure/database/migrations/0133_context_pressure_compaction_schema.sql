-- 重建压力裁剪标记表：同一次工具执行可在多个分支会话中分别记录裁剪标记。
CREATE TABLE tool_result_model_prunes_next (
  session_id TEXT NOT NULL REFERENCES sessions(session_id),
  execution_id TEXT NOT NULL REFERENCES tool_executions(execution_id),
  policy_version INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (session_id, execution_id)
) STRICT;

INSERT INTO tool_result_model_prunes_next(session_id, execution_id, policy_version, created_at)
SELECT session_id, execution_id, policy_version, created_at
FROM tool_result_model_prunes;

DROP TABLE tool_result_model_prunes;
ALTER TABLE tool_result_model_prunes_next RENAME TO tool_result_model_prunes;
CREATE INDEX tool_result_model_prunes_session ON tool_result_model_prunes(session_id);

-- 重建步骤检查点表：运行与会话分别引用各自父表，保留已有检查点。
CREATE TABLE run_step_checkpoints_next (
  run_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  through_part_ordinal INTEGER NOT NULL CHECK (through_part_ordinal >= 0),
  summary TEXT NOT NULL CHECK (length(summary) > 0),
  policy_version INTEGER NOT NULL,
  attempt_id TEXT,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (run_id) REFERENCES runs(run_id),
  FOREIGN KEY (session_id) REFERENCES sessions(session_id),
  FOREIGN KEY (attempt_id, session_id) REFERENCES context_compaction_attempts(attempt_id, session_id)
) STRICT;

INSERT INTO run_step_checkpoints_next(run_id, session_id, through_part_ordinal, summary, policy_version, attempt_id, created_at)
SELECT run_id, session_id, through_part_ordinal, summary, policy_version, attempt_id, created_at
FROM run_step_checkpoints;

DROP TABLE run_step_checkpoints;
ALTER TABLE run_step_checkpoints_next RENAME TO run_step_checkpoints;
