-- 补齐首次提交前已执行的 0034；不重放摘要，不改旧账本，保留现有用量记录。
CREATE TABLE IF NOT EXISTS context_compaction_attempts (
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
