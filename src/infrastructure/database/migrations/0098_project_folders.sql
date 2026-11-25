ALTER TABLE workspaces ADD COLUMN project_name TEXT;
ALTER TABLE workspaces ADD COLUMN project_revision INTEGER NOT NULL DEFAULT 0 CHECK (project_revision >= 0);

-- Keep membership history so removing and re-adding a path cannot reauthorize an old session.
CREATE TABLE project_folders (
  workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id),
  path TEXT NOT NULL,
  added_revision INTEGER NOT NULL CHECK (added_revision >= 0),
  removed_revision INTEGER CHECK (removed_revision > added_revision),
  position INTEGER NOT NULL CHECK (position >= 0),
  PRIMARY KEY (workspace_id, path, added_revision)
) STRICT;
CREATE UNIQUE INDEX project_folders_active_path ON project_folders(workspace_id, path)
  WHERE removed_revision IS NULL;
INSERT INTO project_folders (workspace_id,path,added_revision,position)
SELECT workspace_id,root,0,0 FROM workspaces WHERE kind='project';

ALTER TABLE sessions ADD COLUMN project_revision INTEGER CHECK (project_revision >= 0);
UPDATE sessions SET project_revision=0
WHERE workspace_id IN (SELECT workspace_id FROM workspaces WHERE kind='project')
  AND workspace_bound_at IS NOT NULL;

ALTER TABLE runs ADD COLUMN project_roots TEXT CHECK (json_valid(project_roots));
