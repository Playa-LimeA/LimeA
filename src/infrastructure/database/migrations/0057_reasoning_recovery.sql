-- 保留失败尝试与分块原文，另存恢复隔离事实；旧分块不猜测尝试归属。
ALTER TABLE message_parts ADD COLUMN attempt_id TEXT REFERENCES model_attempts(attempt_id);
CREATE INDEX message_parts_attempt ON message_parts(attempt_id) WHERE attempt_id IS NOT NULL;
CREATE TABLE model_attempt_recoveries (
  attempt_id TEXT PRIMARY KEY REFERENCES model_attempts(attempt_id),
  run_id TEXT NOT NULL REFERENCES runs(run_id),
  message_id TEXT NOT NULL REFERENCES messages(message_id),
  checkpoint_revision INTEGER NOT NULL CHECK (checkpoint_revision > 0),
  created_at INTEGER NOT NULL
) STRICT;
