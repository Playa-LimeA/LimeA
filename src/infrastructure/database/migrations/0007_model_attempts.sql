-- 发布后冻结。模型请求重试不重放工具，不修改既有步骤及执行结果。
CREATE TABLE model_attempts (
  attempt_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(run_id),
  step_id TEXT NOT NULL,
  step_ordinal INTEGER NOT NULL CHECK (step_ordinal BETWEEN 0 AND 4),
  attempt INTEGER NOT NULL CHECK (attempt BETWEEN 1 AND 3),
  status TEXT NOT NULL CHECK (status IN ('requesting','succeeded','failed','cancelled','timeout','interrupted')),
  finished_at INTEGER,
  payload TEXT NOT NULL CHECK (json_valid(payload)),
  response_body TEXT,
  body_cleared_at INTEGER,
  UNIQUE (run_id, step_ordinal, attempt),
  UNIQUE (step_id, attempt),
  CHECK ((status = 'requesting' AND finished_at IS NULL) OR (status <> 'requesting' AND finished_at IS NOT NULL))
) STRICT;
CREATE INDEX model_attempts_run ON model_attempts(run_id, step_ordinal, attempt);
CREATE INDEX model_attempts_bodies ON model_attempts(finished_at, attempt_id) WHERE response_body IS NOT NULL;

CREATE TABLE model_retry_states (
  run_id TEXT PRIMARY KEY REFERENCES runs(run_id),
  step_id TEXT NOT NULL,
  attempt_id TEXT NOT NULL REFERENCES model_attempts(attempt_id),
  revision INTEGER NOT NULL CHECK (revision > 0),
  payload TEXT NOT NULL CHECK (json_valid(payload))
) STRICT;
