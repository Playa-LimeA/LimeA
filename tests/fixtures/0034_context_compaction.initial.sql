-- 会话摘要只替换模型上下文，不删除用户可见的原始历史。
CREATE TABLE context_compactions (
  session_id TEXT PRIMARY KEY REFERENCES sessions(session_id),
  through_sequence INTEGER NOT NULL CHECK (through_sequence > 0),
  summary TEXT NOT NULL CHECK (length(summary) > 0),
  run_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (run_id, session_id) REFERENCES runs(run_id, session_id)
) STRICT;
