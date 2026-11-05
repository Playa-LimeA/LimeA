-- 子代理工具与持久调度；父表重建由迁移器在关闭外键且持有写事务时执行。
CREATE TABLE tool_executions_next (
  execution_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(run_id),
  step_id TEXT NOT NULL,
  call_id TEXT NOT NULL CHECK (length(call_id) BETWEEN 1 AND 192),
  message_id TEXT NOT NULL REFERENCES messages(message_id),
  part_id TEXT NOT NULL,
  ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
  name TEXT NOT NULL CHECK (name IN ('Read','ReadImage','Glob','Grep','Edit','Write','WebFetch','WebSearch','Skill','Ask','shell','job','Todo','Automation','PopQuiz','SpawnAgent','GetAgent','SendAgent','WaitAgents','StopAgent','BrowserControl','BrowserTabs','BrowserNavigate','BrowserRead','BrowserInspect','BrowserAct','BrowserScreenshot','BrowserWait','KnowledgeBase','KnowledgeImport','KnowledgeRead','KnowledgeSearch','KnowledgeWritePage','KnowledgeTask') OR (length(name) BETWEEN 25 AND 56 AND substr(name,1,7) = 'plugin_' AND substr(name,8,16) NOT GLOB '*[^0-9a-f]*' AND substr(name,24,1) = '_' AND substr(name,25,1) GLOB '[a-z]' AND substr(name,25) NOT GLOB '*[^a-z0-9_]*')),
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


CREATE TABLE knowledge_bases (base_id TEXT PRIMARY KEY, status TEXT NOT NULL CHECK(status IN ('active','disabled','deleting')), revision INTEGER NOT NULL CHECK(revision>0), payload TEXT NOT NULL CHECK(json_valid(payload))) STRICT;
CREATE TABLE session_knowledge_bindings (session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE, base_id TEXT NOT NULL REFERENCES knowledge_bases(base_id) ON DELETE CASCADE, revision INTEGER NOT NULL, payload TEXT NOT NULL CHECK(json_valid(payload)), PRIMARY KEY(session_id,base_id)) STRICT;
CREATE TABLE knowledge_sources (source_id TEXT PRIMARY KEY, base_id TEXT NOT NULL REFERENCES knowledge_bases(base_id) ON DELETE CASCADE, current_version_id TEXT, status TEXT NOT NULL CHECK(status IN ('active','disabled')), payload TEXT NOT NULL CHECK(json_valid(payload))) STRICT;
CREATE INDEX knowledge_sources_base ON knowledge_sources(base_id,source_id);
CREATE TABLE knowledge_source_versions (version_id TEXT PRIMARY KEY, source_id TEXT NOT NULL REFERENCES knowledge_sources(source_id) ON DELETE CASCADE, base_id TEXT NOT NULL REFERENCES knowledge_bases(base_id) ON DELETE CASCADE, status TEXT NOT NULL CHECK(status IN ('staging','sealed','failed')), operation_key TEXT NOT NULL, fingerprint TEXT NOT NULL, payload TEXT NOT NULL CHECK(json_valid(payload)), UNIQUE(base_id,operation_key)) STRICT;
CREATE INDEX knowledge_versions_source ON knowledge_source_versions(source_id,version_id);
CREATE TABLE knowledge_source_bytes (version_id TEXT NOT NULL REFERENCES knowledge_source_versions(version_id) ON DELETE CASCADE, ordinal INTEGER NOT NULL CHECK(ordinal>=0), bytes BLOB NOT NULL CHECK(length(bytes) BETWEEN 1 AND 262144), PRIMARY KEY(version_id,ordinal)) STRICT;
CREATE TABLE knowledge_extractions (extraction_id TEXT PRIMARY KEY, version_id TEXT NOT NULL REFERENCES knowledge_source_versions(version_id) ON DELETE CASCADE, base_id TEXT NOT NULL REFERENCES knowledge_bases(base_id) ON DELETE CASCADE, status TEXT NOT NULL CHECK(status IN ('extracting','complete','partial','failed')), is_current INTEGER NOT NULL CHECK(is_current IN (0,1)), payload TEXT NOT NULL CHECK(json_valid(payload))) STRICT;
CREATE UNIQUE INDEX knowledge_current_extraction ON knowledge_extractions(version_id) WHERE is_current=1;
CREATE TABLE knowledge_text_blocks (block_id TEXT PRIMARY KEY, extraction_id TEXT NOT NULL REFERENCES knowledge_extractions(extraction_id) ON DELETE CASCADE, version_id TEXT NOT NULL REFERENCES knowledge_source_versions(version_id) ON DELETE CASCADE, base_id TEXT NOT NULL REFERENCES knowledge_bases(base_id) ON DELETE CASCADE, ordinal INTEGER NOT NULL, char_start INTEGER NOT NULL, char_end INTEGER NOT NULL, payload TEXT NOT NULL CHECK(json_valid(payload)), UNIQUE(extraction_id,ordinal)) STRICT;
CREATE INDEX knowledge_blocks_extraction ON knowledge_text_blocks(extraction_id,ordinal);
CREATE INDEX knowledge_blocks_offsets ON knowledge_text_blocks(extraction_id,char_end);
CREATE TABLE knowledge_import_manifests (manifest_id TEXT PRIMARY KEY, base_id TEXT NOT NULL REFERENCES knowledge_bases(base_id) ON DELETE CASCADE, status TEXT NOT NULL, revision INTEGER NOT NULL, payload TEXT NOT NULL CHECK(json_valid(payload))) STRICT;
CREATE TABLE knowledge_manifest_entries (entry_id TEXT PRIMARY KEY, manifest_id TEXT NOT NULL REFERENCES knowledge_import_manifests(manifest_id) ON DELETE CASCADE, base_id TEXT NOT NULL REFERENCES knowledge_bases(base_id) ON DELETE CASCADE, status TEXT NOT NULL, payload TEXT NOT NULL CHECK(json_valid(payload)), UNIQUE(manifest_id,entry_id)) STRICT;
CREATE INDEX knowledge_entries_manifest ON knowledge_manifest_entries(manifest_id,entry_id);
CREATE TABLE knowledge_tasks (task_id TEXT PRIMARY KEY, base_id TEXT NOT NULL REFERENCES knowledge_bases(base_id) ON DELETE CASCADE, session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE, status TEXT NOT NULL, generation INTEGER NOT NULL, input_revision INTEGER NOT NULL, payload TEXT NOT NULL CHECK(json_valid(payload))) STRICT;
CREATE INDEX knowledge_tasks_base ON knowledge_tasks(base_id,task_id);
CREATE TABLE knowledge_task_events (event_id INTEGER PRIMARY KEY, task_id TEXT NOT NULL REFERENCES knowledge_tasks(task_id) ON DELETE CASCADE, status TEXT NOT NULL, generation INTEGER NOT NULL, created_at INTEGER NOT NULL) STRICT;
CREATE TABLE knowledge_retrieval_receipts (receipt_id TEXT PRIMARY KEY, base_id TEXT NOT NULL REFERENCES knowledge_bases(base_id) ON DELETE CASCADE, task_id TEXT REFERENCES knowledge_tasks(task_id) ON DELETE CASCADE, session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE, run_id TEXT REFERENCES runs(run_id) ON DELETE CASCADE, payload TEXT NOT NULL CHECK(json_valid(payload))) STRICT;
CREATE INDEX knowledge_receipts_run ON knowledge_retrieval_receipts(run_id,receipt_id);
CREATE TABLE knowledge_deliveries (delivery_id TEXT PRIMARY KEY, receipt_id TEXT NOT NULL REFERENCES knowledge_retrieval_receipts(receipt_id) ON DELETE CASCADE, attempt_id TEXT NOT NULL REFERENCES model_attempts(attempt_id) ON DELETE CASCADE, payload TEXT NOT NULL CHECK(json_valid(payload)), UNIQUE(receipt_id,attempt_id)) STRICT;
CREATE TABLE knowledge_checkpoints (checkpoint_id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES knowledge_tasks(task_id) ON DELETE CASCADE, base_id TEXT NOT NULL REFERENCES knowledge_bases(base_id) ON DELETE CASCADE, operation_key TEXT NOT NULL, fingerprint TEXT NOT NULL, payload TEXT NOT NULL CHECK(json_valid(payload)), UNIQUE(task_id,operation_key)) STRICT;
CREATE TABLE knowledge_pages (page_id TEXT PRIMARY KEY, base_id TEXT NOT NULL REFERENCES knowledge_bases(base_id) ON DELETE CASCADE, revision_id TEXT NOT NULL, maintenance TEXT NOT NULL CHECK(maintenance IN ('model','human')), payload TEXT NOT NULL CHECK(json_valid(payload))) STRICT;
CREATE TABLE knowledge_page_revisions (revision_id TEXT PRIMARY KEY, page_id TEXT NOT NULL REFERENCES knowledge_pages(page_id) ON DELETE CASCADE, base_id TEXT NOT NULL REFERENCES knowledge_bases(base_id) ON DELETE CASCADE, payload TEXT NOT NULL CHECK(json_valid(payload))) STRICT;
CREATE TABLE knowledge_change_sets (change_set_id TEXT PRIMARY KEY, base_id TEXT NOT NULL REFERENCES knowledge_bases(base_id) ON DELETE CASCADE, task_id TEXT NOT NULL REFERENCES knowledge_tasks(task_id) ON DELETE CASCADE, operation_key TEXT NOT NULL, fingerprint TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('draft','published','conflict','review','superseded')), payload TEXT NOT NULL CHECK(json_valid(payload)), UNIQUE(base_id,operation_key)) STRICT;
CREATE TABLE knowledge_index_state (id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, healthy INTEGER NOT NULL CHECK(healthy IN (0,1))) STRICT;
INSERT INTO knowledge_index_state VALUES(1,1,1);
CREATE TABLE knowledge_search_documents (document_id TEXT PRIMARY KEY, base_id TEXT NOT NULL REFERENCES knowledge_bases(base_id) ON DELETE CASCADE, kind TEXT NOT NULL CHECK(kind IN ('source','page','checkpoint')), title TEXT NOT NULL, body TEXT NOT NULL, payload TEXT NOT NULL CHECK(json_valid(payload))) STRICT;
CREATE INDEX knowledge_search_base ON knowledge_search_documents(base_id,document_id);
CREATE VIRTUAL TABLE knowledge_search_fts USING fts5(document_id UNINDEXED, body, tokenize='trigram');
CREATE TRIGGER knowledge_search_insert AFTER INSERT ON knowledge_search_documents BEGIN INSERT INTO knowledge_search_fts(document_id,body) VALUES(new.document_id,new.body); END;
CREATE TRIGGER knowledge_search_delete AFTER DELETE ON knowledge_search_documents BEGIN DELETE FROM knowledge_search_fts WHERE document_id=old.document_id; END;
CREATE TRIGGER knowledge_search_update AFTER UPDATE ON knowledge_search_documents BEGIN DELETE FROM knowledge_search_fts WHERE document_id=old.document_id; INSERT INTO knowledge_search_fts(document_id,body) VALUES(new.document_id,new.body); END;

-- 浏览器登录态访问与普通联网授权分开；既有 domain 授权不自动升级。
CREATE TABLE tool_approvals_next (
  approval_id TEXT PRIMARY KEY,
  execution_id TEXT NOT NULL REFERENCES tool_executions(execution_id),
  path TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'file' CHECK (kind IN ('file','command','directory','domain','browser','knowledge-base')),
  access_mode TEXT NOT NULL DEFAULT 'read' CHECK (access_mode IN ('read','write')),
  input_json TEXT NOT NULL CHECK (json_valid(input_json)),
  status TEXT NOT NULL CHECK (status IN ('pending','approved','denied','expired')),
  automatic INTEGER NOT NULL CHECK (automatic IN (0,1)),
  created_at INTEGER NOT NULL,
  decided_at INTEGER,
  UNIQUE (execution_id,kind,path,access_mode)
) STRICT;
INSERT INTO tool_approvals_next (approval_id,execution_id,path,kind,access_mode,input_json,status,automatic,created_at,decided_at)
  SELECT approval_id,execution_id,path,kind,access_mode,input_json,status,automatic,created_at,decided_at FROM tool_approvals;
DROP TABLE tool_approvals;
ALTER TABLE tool_approvals_next RENAME TO tool_approvals;
CREATE INDEX approvals_status ON tool_approvals(status,execution_id);

CREATE TABLE knowledge_deletions (base_id TEXT PRIMARY KEY, status TEXT NOT NULL CHECK(status IN ('pending','completed')), payload TEXT NOT NULL CHECK(json_valid(payload))) STRICT;
