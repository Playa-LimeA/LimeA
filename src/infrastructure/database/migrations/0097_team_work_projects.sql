CREATE TABLE team_work_projects (
  character_id TEXT PRIMARY KEY REFERENCES character_library(character_id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE
) STRICT;
CREATE INDEX team_work_projects_workspace ON team_work_projects(workspace_id);

CREATE TRIGGER team_work_project_removed AFTER DELETE ON workspace_modes
WHEN OLD.conversation_mode = 'work'
BEGIN
  DELETE FROM team_work_projects WHERE workspace_id = OLD.workspace_id;
END;

CREATE TRIGGER team_work_project_archived AFTER UPDATE OF archived_at ON workspace_modes
WHEN NEW.conversation_mode = 'work' AND OLD.archived_at IS NULL AND NEW.archived_at IS NOT NULL
BEGIN
  DELETE FROM team_work_projects WHERE workspace_id = NEW.workspace_id;
END;
