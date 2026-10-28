-- 扩大单步骤尝试次数上限，保留历史请求、用量及重试状态。
PRAGMA defer_foreign_keys=ON;
CREATE TABLE model_attempts_next (
  attempt_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(run_id),
  step_id TEXT NOT NULL,
  step_ordinal INTEGER NOT NULL CHECK (step_ordinal BETWEEN 0 AND 24),
  attempt INTEGER NOT NULL CHECK (attempt BETWEEN 1 AND 6),
  status TEXT NOT NULL CHECK (status IN ('requesting','succeeded','failed','cancelled','timeout','interrupted')),
  finished_at INTEGER,
  payload TEXT NOT NULL CHECK (json_valid(payload)),
  response_body TEXT,
  body_cleared_at INTEGER,
  started_at INTEGER,
  model_id TEXT,
  input_tokens INTEGER,
  output_tokens INTEGER,
  reasoning_tokens INTEGER,
  cache_read_tokens INTEGER,
  cache_write_tokens INTEGER,
  total_tokens INTEGER,
  UNIQUE (run_id, step_ordinal, attempt),
  UNIQUE (step_id, attempt),
  CHECK ((status = 'requesting' AND finished_at IS NULL) OR (status <> 'requesting' AND finished_at IS NOT NULL))
) STRICT;
CREATE TABLE model_retry_states_next (
  run_id TEXT PRIMARY KEY REFERENCES runs(run_id),
  step_id TEXT NOT NULL,
  attempt_id TEXT NOT NULL REFERENCES model_attempts_next(attempt_id),
  revision INTEGER NOT NULL CHECK (revision > 0),
  payload TEXT NOT NULL CHECK (json_valid(payload))
) STRICT;
INSERT INTO model_attempts_next SELECT * FROM model_attempts;
INSERT INTO model_retry_states_next SELECT * FROM model_retry_states;
DROP TABLE model_retry_states;
DROP TABLE model_attempts;
ALTER TABLE model_attempts_next RENAME TO model_attempts;
ALTER TABLE model_retry_states_next RENAME TO model_retry_states;
CREATE INDEX model_attempts_run ON model_attempts(run_id,step_ordinal,attempt);
CREATE INDEX model_attempts_bodies ON model_attempts(finished_at,attempt_id) WHERE response_body IS NOT NULL;
CREATE INDEX model_attempts_usage_day ON model_attempts(finished_at);
