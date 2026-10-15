-- 发布后冻结。迁移只按已保存路径字符串去重，不访问文件系统。
CREATE TABLE workspaces (
  workspace_id TEXT PRIMARY KEY,
  root TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK (kind IN ('project', 'conversation')),
  last_selected_at INTEGER NOT NULL CHECK (last_selected_at >= 0),
  visible INTEGER NOT NULL DEFAULT 1 CHECK (visible IN (0,1))
) STRICT;
ALTER TABLE sessions ADD COLUMN workspace_id TEXT REFERENCES workspaces(workspace_id);
ALTER TABLE sessions ADD COLUMN workspace_bound_at INTEGER;
ALTER TABLE sessions ADD COLUMN permission_mode TEXT NOT NULL DEFAULT 'request' CHECK (permission_mode IN ('request','auto','full'));
ALTER TABLE runs ADD COLUMN workspace_id TEXT REFERENCES workspaces(workspace_id);
ALTER TABLE runs ADD COLUMN permission_mode TEXT CHECK (permission_mode IN ('request','auto','full'));
ALTER TABLE runs ADD COLUMN policy_version INTEGER;
INSERT INTO workspaces(workspace_id,root,kind,last_selected_at)
SELECT 'legacy-workspace-' || min(rowid), workspace_root, 'project', max(updated_at)
FROM sessions WHERE workspace_root IS NOT NULL GROUP BY workspace_root;
UPDATE sessions SET workspace_id = (SELECT workspace_id FROM workspaces WHERE root = sessions.workspace_root);
UPDATE sessions SET workspace_bound_at = (SELECT min(created_at) FROM messages WHERE session_id = sessions.session_id AND role = 'user');
CREATE TRIGGER session_workspace_immutable BEFORE UPDATE OF workspace_id, workspace_root ON sessions
WHEN OLD.workspace_bound_at IS NOT NULL AND OLD.workspace_id IS NOT NULL AND (NEW.workspace_id IS NOT OLD.workspace_id OR NEW.workspace_root IS NOT OLD.workspace_root)
BEGIN SELECT RAISE(ABORT, 'workspace-binding-immutable'); END;
CREATE TABLE sandbox_setup (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  attempted INTEGER NOT NULL CHECK (attempted IN (0,1)),
  status TEXT NOT NULL,
  error_code TEXT,
  updated_at INTEGER NOT NULL
) STRICT;
