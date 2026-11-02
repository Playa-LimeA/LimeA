-- 子代理工具与持久调度；父表重建由迁移器在关闭外键且持有写事务时执行。
CREATE TABLE tool_executions_next (
  execution_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(run_id),
  step_id TEXT NOT NULL,
  call_id TEXT NOT NULL CHECK (length(call_id) BETWEEN 1 AND 192),
  message_id TEXT NOT NULL REFERENCES messages(message_id),
  part_id TEXT NOT NULL,
  ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
  name TEXT NOT NULL CHECK (name IN ('Read','ReadImage','Glob','Grep','Edit','Write','WebFetch','WebSearch','Skill','Ask','shell','job','Todo','Automation','PopQuiz','SpawnAgent','GetAgent','SendAgent','WaitAgents','StopAgent') OR (length(name) BETWEEN 25 AND 56 AND substr(name,1,7) = 'plugin_' AND substr(name,8,16) NOT GLOB '*[^0-9a-f]*' AND substr(name,24,1) = '_' AND substr(name,25,1) GLOB '[a-z]' AND substr(name,25) NOT GLOB '*[^a-z0-9_]*')),
  status TEXT NOT NULL CHECK (status IN ('input-streaming', 'queued', 'running', 'succeeded', 'failed', 'cancelled', 'unknown')),
  input_json TEXT CHECK (input_json IS NULL OR json_valid(input_json)),
  result_json TEXT CHECK (result_json IS NULL OR (json_valid(result_json) AND length(CAST(result_json AS BLOB)) <= 2097152)),
  error_code TEXT,
  created_at INTEGER NOT NULL,
  started_at INTEGER,
  finished_at INTEGER,
  error_message TEXT CHECK (error_message IS NULL OR length(error_message) <= 2048),
  FOREIGN KEY (step_id, run_id) REFERENCES model_steps(step_id, run_id),
  UNIQUE (run_id, step_id, call_id),
  UNIQUE (message_id, part_id),
  CHECK ((status = 'succeeded' AND result_json IS NOT NULL) OR (status <> 'succeeded' AND result_json IS NULL)),
  CHECK ((status IN ('input-streaming','queued','running') AND finished_at IS NULL) OR (status NOT IN ('input-streaming','queued','running') AND finished_at IS NOT NULL))
) STRICT;

INSERT INTO tool_executions_next SELECT * FROM tool_executions;
DROP TABLE tool_executions;
ALTER TABLE tool_executions_next RENAME TO tool_executions;
CREATE UNIQUE INDEX tool_executions_execution_run ON tool_executions(execution_id, run_id);
CREATE INDEX tools_run ON tool_executions(run_id, ordinal);

CREATE TABLE subagent_settings (id INTEGER PRIMARY KEY CHECK(id=1), settings_json TEXT NOT NULL CHECK(json_valid(settings_json))) STRICT;
CREATE TABLE subagent_sessions (
  child_session_id TEXT PRIMARY KEY REFERENCES sessions(session_id),
  root_session_id TEXT NOT NULL REFERENCES sessions(session_id),
  agent_id TEXT NOT NULL UNIQUE
) STRICT;
CREATE TABLE subagent_tasks (
  task_id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL REFERENCES subagent_sessions(agent_id),
  root_session_id TEXT NOT NULL REFERENCES sessions(session_id),
  child_session_id TEXT NOT NULL REFERENCES sessions(session_id),
  parent_run_id TEXT NOT NULL REFERENCES runs(run_id),
  child_run_id TEXT UNIQUE REFERENCES runs(run_id),
  execution_id TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL, task TEXT NOT NULL,
  preset_json TEXT NOT NULL CHECK(json_valid(preset_json)),
  model_id TEXT,
  status TEXT NOT NULL CHECK(status IN ('queued','running','completed','failed','cancelled','interrupted')),
  stop_requested INTEGER NOT NULL DEFAULT 0 CHECK(stop_requested IN (0,1)),
  created_at INTEGER NOT NULL, finished_at INTEGER,
  result TEXT, error_code TEXT
) STRICT;
CREATE UNIQUE INDEX subagent_one_active ON subagent_tasks(agent_id) WHERE status IN ('queued','running');
CREATE INDEX subagent_parent ON subagent_tasks(parent_run_id,created_at);
CREATE INDEX subagent_root ON subagent_tasks(root_session_id,created_at);
CREATE TABLE subagent_events (
  event_id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL REFERENCES runs(run_id),
  task_id TEXT REFERENCES subagent_tasks(task_id),
  kind TEXT NOT NULL CHECK(kind IN ('result','steer')),
  text TEXT NOT NULL, request_key TEXT NOT NULL,
  delivered_step TEXT, delivery_run_id TEXT REFERENCES runs(run_id), acknowledged INTEGER NOT NULL DEFAULT 0,
  UNIQUE(run_id,request_key)
) STRICT;
CREATE INDEX subagent_events_pending ON subagent_events(run_id,acknowledged,event_id);
CREATE TABLE subagent_waits (run_id TEXT PRIMARY KEY REFERENCES runs(run_id), waiting INTEGER NOT NULL CHECK(waiting IN (0,1))) STRICT;
CREATE TABLE run_origins (run_id TEXT PRIMARY KEY REFERENCES runs(run_id), origin TEXT NOT NULL CHECK(origin IN ('automation','subagent'))) STRICT;

CREATE TABLE subagent_inbox_closed (run_id TEXT PRIMARY KEY REFERENCES runs(run_id)) STRICT;

-- Keep snapshots on their original child run; expose the parent tree for review/rewind.
CREATE VIEW subagent_file_changes AS
SELECT s.*,coalesce(t.root_session_id,s.session_id) AS owner_session_id,
 coalesce(t.parent_run_id,s.run_id) AS owner_run_id
FROM file_change_snapshots s LEFT JOIN subagent_tasks t ON t.child_run_id=s.run_id;

CREATE TABLE file_change_rewind_items_next (
  rewind_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  change_id TEXT NOT NULL REFERENCES file_change_snapshots(change_id),
  action TEXT NOT NULL CHECK(action IN ('restore','delete')),
  expected_sha TEXT, journal_sha TEXT,
  journal_blob TEXT REFERENCES file_content_blobs(sha256),
  result TEXT NOT NULL CHECK(result IN ('pending','restored','deleted','skipped','failed','unknown')),
  PRIMARY KEY(rewind_id,change_id),
  FOREIGN KEY(rewind_id,session_id) REFERENCES file_change_rewinds(rewind_id,session_id)
) STRICT;
INSERT INTO file_change_rewind_items_next SELECT * FROM file_change_rewind_items;
DROP TABLE file_change_rewind_items;
ALTER TABLE file_change_rewind_items_next RENAME TO file_change_rewind_items;
CREATE TRIGGER rewind_tree_membership BEFORE INSERT ON file_change_rewind_items
WHEN NOT EXISTS (
 SELECT 1 FROM file_change_rewinds r JOIN subagent_file_changes s
 ON s.owner_session_id=r.session_id AND s.owner_run_id=r.run_id
 WHERE r.rewind_id=NEW.rewind_id AND s.change_id=NEW.change_id
)
BEGIN SELECT RAISE(ABORT,'file-change-rewind-scope'); END;

CREATE TABLE subagent_write_waits (run_id TEXT PRIMARY KEY REFERENCES runs(run_id), waiting INTEGER NOT NULL CHECK(waiting IN (0,1))) STRICT;
