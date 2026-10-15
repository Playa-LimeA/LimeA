ALTER TABLE sessions ADD COLUMN pinned_at INTEGER;
ALTER TABLE sessions ADD COLUMN archived_at INTEGER;
ALTER TABLE sessions ADD COLUMN is_unread INTEGER NOT NULL DEFAULT 0 CHECK (is_unread IN (0,1));
ALTER TABLE workspaces ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0;
ALTER TABLE workspaces ADD COLUMN archived_at INTEGER;
CREATE INDEX sessions_sidebar_activity ON sessions(archived_at, updated_at DESC, session_id DESC);
CREATE INDEX workspaces_sidebar_order ON workspaces(kind, archived_at, visible, sort_order, last_selected_at DESC);
