-- 会话私有归档只读工具；保持既有工具字段和约束。
CREATE TABLE tool_executions_next (
  execution_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(run_id),
  step_id TEXT NOT NULL,
  call_id TEXT NOT NULL CHECK (length(call_id) BETWEEN 1 AND 192),
  message_id TEXT NOT NULL REFERENCES messages(message_id),
  part_id TEXT NOT NULL,
  ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
  name TEXT NOT NULL CHECK (name IN ('Read','ReadImage','Glob','Grep','Edit','Write','WebFetch','WebSearch','Skill','Ask','shell','job','Todo','Automation','PopQuiz','SpawnAgent','GetAgent','SendAgent','WaitAgents','StopAgent','BrowserControl','BrowserTabs','BrowserNavigate','BrowserRead','BrowserInspect','BrowserAct','BrowserScreenshot','BrowserWait','KnowledgeBase','KnowledgeImport','KnowledgeRead','KnowledgeSearch','KnowledgeWritePage','KnowledgeTask','ContextArchive') OR (length(name) BETWEEN 25 AND 56 AND substr(name,1,7) = 'plugin_' AND substr(name,8,16) NOT GLOB '*[^0-9a-f]*' AND substr(name,24,1) = '_' AND substr(name,25,1) GLOB '[a-z]' AND substr(name,25) NOT GLOB '*[^a-z0-9_]*')),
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

CREATE UNIQUE INDEX compaction_attempt_session ON context_compaction_attempts(attempt_id,session_id);
CREATE TABLE context_archive_jobs (
  job_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(session_id),
  owner_run_id TEXT NOT NULL,
  generation INTEGER NOT NULL CHECK(generation>0),
  status TEXT NOT NULL CHECK(status IN ('freezing','ready','published')),
  expected_through INTEGER NOT NULL CHECK(expected_through>=0),
  through_sequence INTEGER NOT NULL CHECK(through_sequence>0),
  payload TEXT NOT NULL CHECK(json_valid(payload)),
  UNIQUE(job_id,session_id),
  FOREIGN KEY(owner_run_id,session_id) REFERENCES runs(run_id,session_id)
) STRICT;
CREATE INDEX context_archive_jobs_session ON context_archive_jobs(session_id,status,through_sequence);
CREATE TABLE context_archive_records (
  job_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  record_key TEXT NOT NULL,
  source_kind TEXT NOT NULL,
  source_id TEXT NOT NULL,
  source_length INTEGER NOT NULL CHECK(source_length>=0),
  origin TEXT NOT NULL CHECK(json_valid(origin)),
  PRIMARY KEY(job_id,record_key),
  FOREIGN KEY(job_id,session_id) REFERENCES context_archive_jobs(job_id,session_id) ON DELETE CASCADE
) STRICT;
CREATE TABLE context_archive_chunks (
  chunk_id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  ordinal INTEGER NOT NULL CHECK(ordinal>=0),
  content TEXT NOT NULL CHECK(length(CAST(content AS BLOB)) BETWEEN 1 AND 8192),
  hash TEXT NOT NULL,
  origin TEXT NOT NULL CHECK(json_valid(origin)),
  UNIQUE(chunk_id,session_id),
  UNIQUE(job_id,ordinal),
  FOREIGN KEY(job_id,session_id) REFERENCES context_archive_jobs(job_id,session_id) ON DELETE CASCADE
) STRICT;
CREATE TABLE context_archive_attempts (
  attempt_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  job_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  generation INTEGER NOT NULL,
  page_id TEXT NOT NULL,
  input_hash TEXT NOT NULL,
  plan TEXT NOT NULL CHECK(json_valid(plan)),
  FOREIGN KEY(job_id,session_id) REFERENCES context_archive_jobs(job_id,session_id),
  FOREIGN KEY(run_id,session_id) REFERENCES runs(run_id,session_id),
  FOREIGN KEY(attempt_id,session_id) REFERENCES context_compaction_attempts(attempt_id,session_id)
) STRICT;
CREATE TABLE context_archive_pages (
  page_id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  title TEXT NOT NULL,
  level INTEGER NOT NULL CHECK(level BETWEEN 0 AND 1000000),
  content TEXT NOT NULL CHECK(length(CAST(content AS BLOB)) BETWEEN 1 AND 8192),
  hash TEXT NOT NULL,
  input_hash TEXT NOT NULL,
  inputs TEXT NOT NULL CHECK(json_valid(inputs)),
  attempt_id TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  UNIQUE(page_id,session_id),
  FOREIGN KEY(job_id,session_id) REFERENCES context_archive_jobs(job_id,session_id),
  FOREIGN KEY(attempt_id,session_id) REFERENCES context_compaction_attempts(attempt_id,session_id)
) STRICT;
CREATE INDEX context_archive_pages_job ON context_archive_pages(job_id,page_id);
CREATE INDEX context_archive_pages_session ON context_archive_pages(session_id,page_id);
CREATE INDEX context_archive_chunks_session ON context_archive_chunks(session_id,chunk_id);
CREATE TABLE context_archive_heads (
  session_id TEXT PRIMARY KEY REFERENCES sessions(session_id),
  job_id TEXT NOT NULL,
  root_page_id TEXT NOT NULL,
  through_sequence INTEGER NOT NULL,
  revision INTEGER NOT NULL CHECK(revision>0),
  FOREIGN KEY(job_id,session_id) REFERENCES context_archive_jobs(job_id,session_id),
  FOREIGN KEY(root_page_id,session_id) REFERENCES context_archive_pages(page_id,session_id)
) STRICT;


