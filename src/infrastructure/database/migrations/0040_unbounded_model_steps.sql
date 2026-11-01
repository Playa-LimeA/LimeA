-- 取消每运行模型步骤的固定次数上限，保留单步骤失败重试上限。
-- 迁移器在同一事务内执行；暂存后显式删除、重建并回填父表，使延迟外键
-- 在回填时重新核对。保留子表及原表名，避免重建工具、审批等关联记录。
PRAGMA defer_foreign_keys=ON;

CREATE TEMP TABLE migration_0040_model_steps AS SELECT * FROM model_steps;
DELETE FROM model_steps;
DROP TABLE model_steps;
CREATE TABLE model_steps (
  step_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(run_id),
  ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
  status TEXT NOT NULL CHECK (status IN ('streaming','complete','interrupted')),
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  UNIQUE (run_id, ordinal),
  UNIQUE (step_id, run_id),
  CHECK ((status = 'streaming' AND finished_at IS NULL) OR (status <> 'streaming' AND finished_at IS NOT NULL))
) STRICT;
INSERT INTO model_steps SELECT * FROM migration_0040_model_steps;
DROP TABLE migration_0040_model_steps;

CREATE TEMP TABLE migration_0040_model_attempts AS SELECT * FROM model_attempts;
DELETE FROM model_attempts;
DROP TABLE model_attempts;
CREATE TABLE model_attempts (
  attempt_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(run_id),
  step_id TEXT NOT NULL,
  step_ordinal INTEGER NOT NULL CHECK (step_ordinal >= 0),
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
INSERT INTO model_attempts SELECT * FROM migration_0040_model_attempts;
DROP TABLE migration_0040_model_attempts;
CREATE INDEX model_attempts_run ON model_attempts(run_id,step_ordinal,attempt);
CREATE INDEX model_attempts_bodies ON model_attempts(finished_at,attempt_id) WHERE response_body IS NOT NULL;
CREATE INDEX model_attempts_usage_day ON model_attempts(finished_at);
