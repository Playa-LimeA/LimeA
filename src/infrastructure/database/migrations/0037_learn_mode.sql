-- 扩展模式约束。保留父表，避免重建 sessions/runs 使历史记录的外键失效。
-- conversation_mode 是末尾的普通列；只需移除其索引即可用原生 DROP/ADD COLUMN 替换约束。
CREATE TEMP TABLE session_modes_backup (session_id TEXT PRIMARY KEY, conversation_mode TEXT NOT NULL) STRICT;
INSERT INTO session_modes_backup SELECT session_id, conversation_mode FROM sessions;
CREATE TEMP TABLE run_modes_backup (run_id TEXT PRIMARY KEY, conversation_mode TEXT NOT NULL) STRICT;
INSERT INTO run_modes_backup SELECT run_id, conversation_mode FROM runs;

DROP INDEX sessions_mode_updated;
ALTER TABLE sessions DROP COLUMN conversation_mode;
ALTER TABLE sessions ADD COLUMN conversation_mode TEXT NOT NULL DEFAULT 'work'
  CHECK (conversation_mode IN ('work', 'chat', 'learn'));
ALTER TABLE runs DROP COLUMN conversation_mode;
ALTER TABLE runs ADD COLUMN conversation_mode TEXT NOT NULL DEFAULT 'work'
  CHECK (conversation_mode IN ('work', 'chat', 'learn'));

UPDATE sessions SET conversation_mode = (
  SELECT conversation_mode FROM session_modes_backup WHERE session_id = sessions.session_id
);
UPDATE runs SET conversation_mode = (
  SELECT conversation_mode FROM run_modes_backup WHERE run_id = runs.run_id
);
CREATE INDEX sessions_mode_updated ON sessions(conversation_mode, updated_at DESC, session_id DESC);

DROP TABLE session_modes_backup;
DROP TABLE run_modes_backup;
