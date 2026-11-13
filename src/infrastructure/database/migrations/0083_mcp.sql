-- MCP 工具及审批约束；保留现有工具与历史记录。
CREATE TABLE tool_executions_next (
  execution_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(run_id),
  step_id TEXT NOT NULL,
  call_id TEXT NOT NULL CHECK (length(call_id) BETWEEN 1 AND 192),
  message_id TEXT NOT NULL REFERENCES messages(message_id),
  part_id TEXT NOT NULL,
  ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
  name TEXT NOT NULL CHECK ((length(name)=52 AND substr(name,1,4)='mcp_' AND substr(name,5) NOT GLOB '*[^0-9a-f]*') OR name IN ('Read','ReadImage','Glob','Grep','Edit','Write','WebFetch','WebSearch','Skill','Ask','shell','job','Todo','Automation','PopQuiz','SpawnAgent','GetAgent','SendAgent','WaitAgents','StopAgent','BrowserControl','BrowserTabs','BrowserNavigate','BrowserRead','BrowserInspect','BrowserAct','BrowserScreenshot','BrowserWait','KnowledgeBase','KnowledgeImport','KnowledgeRead','KnowledgeSearch','KnowledgeWritePage','KnowledgeTask','ContextArchive') OR (length(name) BETWEEN 25 AND 56 AND substr(name,1,7) = 'plugin_' AND substr(name,8,16) NOT GLOB '*[^0-9a-f]*' AND substr(name,24,1) = '_' AND substr(name,25,1) GLOB '[a-z]' AND substr(name,25) NOT GLOB '*[^a-z0-9_]*')),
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


CREATE TABLE tool_approvals_next (
  approval_id TEXT PRIMARY KEY,
  execution_id TEXT NOT NULL REFERENCES tool_executions(execution_id),
  path TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'file' CHECK (kind IN ('file','command','directory','domain','browser','knowledge-base','connection-write','mcp-tool')),
  access_mode TEXT NOT NULL DEFAULT 'read' CHECK (access_mode IN ('read','write')),
  input_json TEXT NOT NULL CHECK (json_valid(input_json)),
  status TEXT NOT NULL CHECK (status IN ('pending','approved','denied','expired')),
  automatic INTEGER NOT NULL CHECK (automatic IN (0,1)),
  created_at INTEGER NOT NULL,
  decided_at INTEGER,
  actor_name TEXT,
  UNIQUE (execution_id,kind,path,access_mode)
) STRICT;
INSERT INTO tool_approvals_next SELECT * FROM tool_approvals;
DROP TABLE tool_approvals;
ALTER TABLE tool_approvals_next RENAME TO tool_approvals;
CREATE INDEX approvals_status ON tool_approvals(status,execution_id);


CREATE TABLE mcp_servers (server_id TEXT PRIMARY KEY, data TEXT NOT NULL CHECK(json_valid(data))) STRICT;
CREATE TABLE mcp_bindings (server_id TEXT NOT NULL REFERENCES mcp_servers(server_id), workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id), data TEXT NOT NULL CHECK(json_valid(data)), PRIMARY KEY(server_id,workspace_id)) STRICT;
-- 审计不随服务、会话或工具删除，以保留未知副作用的阻断事实。
CREATE TABLE mcp_calls (
 execution_id TEXT PRIMARY KEY, run_id TEXT NOT NULL, snapshot TEXT NOT NULL CHECK(json_valid(snapshot)),
 input_json TEXT NOT NULL CHECK(json_valid(input_json)), status TEXT NOT NULL CHECK(status IN ('pending','responded','completed','not-sent','failed','unknown','resolved')),
 result_json TEXT CHECK(result_json IS NULL OR (json_valid(result_json) AND length(CAST(result_json AS BLOB))<=262144)),
 created_at INTEGER NOT NULL, error TEXT, resolution TEXT, revision INTEGER NOT NULL DEFAULT 0,
 dispatch_active INTEGER NOT NULL DEFAULT 1 CHECK(dispatch_active IN(0,1))
) STRICT;
CREATE INDEX mcp_calls_unresolved ON mcp_calls(status);
CREATE INDEX mcp_calls_run ON mcp_calls(run_id);
