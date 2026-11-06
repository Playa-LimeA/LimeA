-- 补齐首次提交前已运行的 0053；旧账本不改，正式版本和早期版本均可升级。
-- 原文偏移沿用 JavaScript UTF-16 单位；冻结函数 limea_utf16_length_v1 在迁移器注册。
CREATE TABLE knowledge_text_blocks_next (block_id TEXT PRIMARY KEY, extraction_id TEXT NOT NULL REFERENCES knowledge_extractions(extraction_id) ON DELETE CASCADE, version_id TEXT NOT NULL REFERENCES knowledge_source_versions(version_id) ON DELETE CASCADE, base_id TEXT NOT NULL REFERENCES knowledge_bases(base_id) ON DELETE CASCADE, ordinal INTEGER NOT NULL, char_start INTEGER NOT NULL, char_end INTEGER NOT NULL, payload TEXT NOT NULL CHECK(json_valid(payload)), UNIQUE(extraction_id,ordinal)) STRICT;
INSERT INTO knowledge_text_blocks_next
  (block_id,extraction_id,version_id,base_id,ordinal,char_start,char_end,payload)
SELECT block_id,extraction_id,version_id,base_id,ordinal,
  coalesce(sum(CASE WHEN json_extract(payload,'$.status')='text' THEN limea_utf16_length_v1(json_extract(payload,'$.text'))+1 ELSE 0 END)
    OVER (PARTITION BY extraction_id ORDER BY ordinal ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING),0),
  sum(CASE WHEN json_extract(payload,'$.status')='text' THEN limea_utf16_length_v1(json_extract(payload,'$.text'))+1 ELSE 0 END)
    OVER (PARTITION BY extraction_id ORDER BY ordinal ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW),
  payload FROM knowledge_text_blocks;
DROP TABLE knowledge_text_blocks;
ALTER TABLE knowledge_text_blocks_next RENAME TO knowledge_text_blocks;
CREATE INDEX knowledge_blocks_extraction ON knowledge_text_blocks(extraction_id,ordinal);
CREATE INDEX knowledge_blocks_offsets ON knowledge_text_blocks(extraction_id,char_end);

CREATE TABLE knowledge_change_sets_next (change_set_id TEXT PRIMARY KEY, base_id TEXT NOT NULL REFERENCES knowledge_bases(base_id) ON DELETE CASCADE, task_id TEXT NOT NULL REFERENCES knowledge_tasks(task_id) ON DELETE CASCADE, operation_key TEXT NOT NULL, fingerprint TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('draft','published','conflict','review','superseded')), payload TEXT NOT NULL CHECK(json_valid(payload)), UNIQUE(base_id,operation_key)) STRICT;
INSERT INTO knowledge_change_sets_next SELECT * FROM knowledge_change_sets;
DROP TABLE knowledge_change_sets;
ALTER TABLE knowledge_change_sets_next RENAME TO knowledge_change_sets;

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

CREATE TABLE IF NOT EXISTS knowledge_deletions (base_id TEXT PRIMARY KEY, status TEXT NOT NULL CHECK(status IN ('pending','completed')), payload TEXT NOT NULL CHECK(json_valid(payload))) STRICT;
