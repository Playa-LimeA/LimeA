-- 会话摘要只替换模型上下文，不删除用户可见的原始历史。
CREATE TABLE context_compactions (
  session_id TEXT PRIMARY KEY REFERENCES sessions(session_id),
  through_sequence INTEGER NOT NULL CHECK (through_sequence > 0),
  summary TEXT NOT NULL CHECK (length(summary) > 0),
  run_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (run_id, session_id) REFERENCES runs(run_id, session_id)
) STRICT;

-- 压缩请求独立记账，不能与对话模型步骤混淆。
CREATE TABLE context_compaction_attempts (
  attempt_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  model_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('requesting', 'succeeded', 'failed', 'cancelled', 'interrupted')),
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  input_tokens INTEGER,
  output_tokens INTEGER,
  reasoning_tokens INTEGER,
  cache_read_tokens INTEGER,
  cache_write_tokens INTEGER,
  total_tokens INTEGER,
  FOREIGN KEY (run_id, session_id) REFERENCES runs(run_id, session_id),
  CHECK ((status = 'requesting' AND finished_at IS NULL) OR (status <> 'requesting' AND finished_at IS NOT NULL))
) STRICT;
