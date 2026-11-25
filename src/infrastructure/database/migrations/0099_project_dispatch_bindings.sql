ALTER TABLE automations ADD COLUMN project_binding TEXT CHECK (json_valid(project_binding));
UPDATE automations SET project_binding=(
  SELECT json_object('root',root,'revision',project_revision) FROM workspaces
  WHERE workspace_id=automations.workspace_id AND kind='project'
) WHERE workspace_id IS NOT NULL;

ALTER TABLE team_work_selections ADD COLUMN project_binding TEXT CHECK (json_valid(project_binding));
UPDATE team_work_selections SET project_binding=(
  SELECT json_object('root',root,'revision',project_revision) FROM workspaces
  WHERE workspace_id=team_work_selections.workspace_id AND kind='project'
);
