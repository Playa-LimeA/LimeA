-- Register GroupSchedule while preserving existing tool executions and indexes.
CREATE TABLE tool_executions_next (
  execution_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(run_id),
  step_id TEXT NOT NULL,
  call_id TEXT NOT NULL CHECK (length(call_id) BETWEEN 1 AND 192),
  message_id TEXT NOT NULL REFERENCES messages(message_id),
  part_id TEXT NOT NULL,
  ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
  name TEXT NOT NULL CHECK ((length(name)=52 AND substr(name,1,4)='mcp_' AND substr(name,5) NOT GLOB '*[^0-9a-f]*') OR name IN ('Read','ReadImage','Glob','Grep','Edit','Write','WebFetch','WebSearch','Skill','Ask','shell','job','Todo','Automation','PopQuiz','SpawnAgent','GetAgent','SendAgent','WaitAgents','StopAgent','BrowserControl','BrowserTabs','BrowserNavigate','BrowserRead','BrowserInspect','BrowserAct','BrowserScreenshot','BrowserWait','KnowledgeBase','KnowledgeImport','KnowledgeRead','KnowledgeSearch','KnowledgeWritePage','KnowledgeTask','ContextArchive','GenerateImage','TeamMessage','TeamWorkDispatch','TeamWorkStatus','TeamWorkAnswer','Remember','UpdateMemory','ListTeamMembers','InstallSkill','ListSkills','GroupSchedule') OR (length(name) BETWEEN 25 AND 56 AND substr(name,1,7) = 'plugin_' AND substr(name,8,16) NOT GLOB '*[^0-9a-f]*' AND substr(name,24,1) = '_' AND substr(name,25,1) GLOB '[a-z]' AND substr(name,25) NOT GLOB '*[^a-z0-9_]*')),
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

ALTER TABLE automations ADD COLUMN group_room_id TEXT;
ALTER TABLE automations ADD COLUMN group_audience TEXT CHECK (
  (group_room_id IS NULL AND group_audience IS NULL) OR
  (group_room_id IS NOT NULL AND owner_character_id IS NOT NULL AND group_audience IS NOT NULL AND json_valid(group_audience))
);
CREATE INDEX automations_group ON automations(group_room_id) WHERE group_room_id IS NOT NULL;

-- Receipts outlive plan deletion so that retrying a call cannot recreate a withdrawn plan.
CREATE TABLE team_group_schedule_receipts (
  execution_id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  reply_id TEXT NOT NULL,
  automation_id TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  intent_key TEXT NOT NULL,
  FOREIGN KEY(room_id,reply_id) REFERENCES team_group_replies(room_id,reply_id) ON DELETE CASCADE,
  FOREIGN KEY(room_id,message_id) REFERENCES team_group_messages(room_id,message_id) ON DELETE CASCADE,
  UNIQUE(room_id,message_id,intent_key)
) STRICT;
CREATE INDEX group_schedule_receipt_reply ON team_group_schedule_receipts(reply_id);

-- Group history survives deletion of the schedule or its run ledger.
CREATE TABLE team_group_schedule_messages (
  message_id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL,
  automation_id TEXT NOT NULL,
  title TEXT NOT NULL,
  prompt TEXT NOT NULL,
  run_id TEXT NOT NULL UNIQUE,
  FOREIGN KEY(room_id,message_id) REFERENCES team_group_messages(room_id,message_id) ON DELETE CASCADE
) STRICT;
