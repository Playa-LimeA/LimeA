UPDATE team_read_access
SET directory = NULL, directory_identity = NULL, revision = revision + 1
WHERE directory IS NOT NULL;

CREATE TRIGGER team_read_project_selected AFTER INSERT ON team_work_projects
BEGIN
  INSERT INTO team_read_access(character_id, revision) VALUES (NEW.character_id, 1)
  ON CONFLICT(character_id) DO UPDATE SET
    directory = NULL, directory_identity = NULL, revision = revision + 1;
END;

CREATE TRIGGER team_read_project_changed AFTER UPDATE OF workspace_id ON team_work_projects
WHEN NEW.workspace_id <> OLD.workspace_id
BEGIN
  INSERT INTO team_read_access(character_id, revision) VALUES (NEW.character_id, 1)
  ON CONFLICT(character_id) DO UPDATE SET
    directory = NULL, directory_identity = NULL, revision = revision + 1;
END;

CREATE TRIGGER team_read_project_removed AFTER DELETE ON team_work_projects
WHEN EXISTS (SELECT 1 FROM character_library WHERE character_id = OLD.character_id)
BEGIN
  INSERT INTO team_read_access(character_id, revision) VALUES (OLD.character_id, 1)
  ON CONFLICT(character_id) DO UPDATE SET
    directory = NULL, directory_identity = NULL, revision = revision + 1;
END;

CREATE TRIGGER team_read_project_root_changed AFTER UPDATE OF root ON workspaces
WHEN NEW.root <> OLD.root
BEGIN
  UPDATE team_read_access
  SET directory = NULL, directory_identity = NULL, revision = revision + 1
  WHERE character_id IN (
    SELECT character_id FROM team_work_projects WHERE workspace_id = NEW.workspace_id
  );
END;
