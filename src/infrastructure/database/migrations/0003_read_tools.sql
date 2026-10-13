-- 发布后冻结。会话工作区、模型步骤与只读工具结果分别持久化。
ALTER TABLE sessions ADD COLUMN workspace_root TEXT;
ALTER TABLE runs ADD COLUMN workspace_root TEXT;

CREATE TABLE model_steps (
  step_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(run_id),
  ordinal INTEGER NOT NULL CHECK (ordinal BETWEEN 0 AND 4),
  status TEXT NOT NULL CHECK (status IN ('streaming', 'complete', 'interrupted')),
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  UNIQUE (run_id, ordinal),
  UNIQUE (step_id, run_id),
  CHECK ((status = 'streaming' AND finished_at IS NULL) OR (status <> 'streaming' AND finished_at IS NOT NULL))
) STRICT;
CREATE TABLE tool_executions (
  execution_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(run_id),
  step_id TEXT NOT NULL,
  call_id TEXT NOT NULL CHECK (length(call_id) BETWEEN 1 AND 192),
  message_id TEXT NOT NULL REFERENCES messages(message_id),
  part_id TEXT NOT NULL,
  ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
  name TEXT NOT NULL CHECK (name = 'Read'),
  status TEXT NOT NULL CHECK (status IN ('input-streaming', 'queued', 'running', 'succeeded', 'failed', 'cancelled', 'unknown')),
  input_json TEXT CHECK (input_json IS NULL OR json_valid(input_json)),
  result_json TEXT CHECK (result_json IS NULL OR (json_valid(result_json) AND length(CAST(result_json AS BLOB)) <= 2097152)),
  error_code TEXT,
  created_at INTEGER NOT NULL,
  started_at INTEGER,
  finished_at INTEGER,
  FOREIGN KEY (step_id, run_id) REFERENCES model_steps(step_id, run_id),
  UNIQUE (run_id, step_id, call_id),
  UNIQUE (message_id, part_id),
  CHECK ((status = 'succeeded' AND result_json IS NOT NULL) OR (status <> 'succeeded' AND result_json IS NULL)),
  CHECK ((status IN ('input-streaming','queued','running') AND finished_at IS NULL) OR (status NOT IN ('input-streaming','queued','running') AND finished_at IS NOT NULL))
) STRICT;
CREATE INDEX tools_run ON tool_executions(run_id, ordinal);

ALTER TABLE message_parts RENAME TO message_parts_before_tools;
CREATE TABLE message_parts (
  message_id TEXT NOT NULL REFERENCES messages(message_id),
  part_id TEXT NOT NULL CHECK (length(part_id) BETWEEN 1 AND 192),
  ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
  kind TEXT NOT NULL CHECK (kind IN ('text', 'reasoning', 'tool')),
  content TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('streaming', 'complete', 'cancelled', 'failed', 'truncated', 'interrupted')),
  started_at INTEGER NOT NULL CHECK (started_at >= 0),
  ended_at INTEGER CHECK (ended_at >= started_at),
  tool_execution_id TEXT REFERENCES tool_executions(execution_id),
  PRIMARY KEY (message_id, part_id),
  UNIQUE (message_id, ordinal),
  CHECK ((kind = 'tool' AND tool_execution_id IS NOT NULL) OR (kind <> 'tool' AND tool_execution_id IS NULL)),
  CHECK ((state = 'streaming' AND ended_at IS NULL) OR (state <> 'streaming' AND ended_at IS NOT NULL))
) STRICT;
INSERT INTO message_parts(message_id,part_id,ordinal,kind,content,state,started_at,ended_at)
SELECT message_id,part_id,ordinal,kind,content,state,started_at,ended_at FROM message_parts_before_tools;
DROP TABLE message_parts_before_tools;
