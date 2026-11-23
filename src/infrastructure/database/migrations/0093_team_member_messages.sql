-- 扩展内置工具名称约束，保留全部既有执行与索引。
CREATE TABLE tool_executions_next (
  execution_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(run_id),
  step_id TEXT NOT NULL,
  call_id TEXT NOT NULL CHECK (length(call_id) BETWEEN 1 AND 192),
  message_id TEXT NOT NULL REFERENCES messages(message_id),
  part_id TEXT NOT NULL,
  ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
  name TEXT NOT NULL CHECK ((length(name)=52 AND substr(name,1,4)='mcp_' AND substr(name,5) NOT GLOB '*[^0-9a-f]*') OR name IN ('Read','ReadImage','Glob','Grep','Edit','Write','WebFetch','WebSearch','Skill','Ask','shell','job','Todo','Automation','PopQuiz','SpawnAgent','GetAgent','SendAgent','WaitAgents','StopAgent','BrowserControl','BrowserTabs','BrowserNavigate','BrowserRead','BrowserInspect','BrowserAct','BrowserScreenshot','BrowserWait','KnowledgeBase','KnowledgeImport','KnowledgeRead','KnowledgeSearch','KnowledgeWritePage','KnowledgeTask','ContextArchive','GenerateImage','TeamMessage') OR (length(name) BETWEEN 25 AND 56 AND substr(name,1,7) = 'plugin_' AND substr(name,8,16) NOT GLOB '*[^0-9a-f]*' AND substr(name,24,1) = '_' AND substr(name,25,1) GLOB '[a-z]' AND substr(name,25) NOT GLOB '*[^a-z0-9_]*')),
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

CREATE TABLE team_company_roster (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  assistant_id TEXT
) STRICT;
CREATE TABLE team_company_members (
  character_id TEXT PRIMARY KEY
) STRICT;
CREATE TABLE team_letters (
  execution_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  sender_id TEXT NOT NULL,
  sender_name TEXT NOT NULL,
  recipient_id TEXT NOT NULL CHECK(recipient_id <> sender_id),
  recipient_name TEXT NOT NULL,
  content TEXT NOT NULL CHECK(length(content) BETWEEN 1 AND 2000),
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX team_letters_sent ON team_letters(sender_id, created_at);
CREATE INDEX team_letters_received ON team_letters(recipient_id, created_at);
