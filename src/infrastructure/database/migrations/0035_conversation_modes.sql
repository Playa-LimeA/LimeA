ALTER TABLE sessions ADD COLUMN conversation_mode TEXT NOT NULL DEFAULT 'work'
  CHECK (conversation_mode IN ('work', 'chat'));
ALTER TABLE runs ADD COLUMN conversation_mode TEXT NOT NULL DEFAULT 'work'
  CHECK (conversation_mode IN ('work', 'chat'));
CREATE INDEX sessions_mode_updated ON sessions(conversation_mode, updated_at DESC, session_id DESC);
