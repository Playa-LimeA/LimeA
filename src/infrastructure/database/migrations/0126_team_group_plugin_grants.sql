CREATE TABLE team_group_plugin_grants (
  room_id TEXT NOT NULL REFERENCES team_groups(room_id) ON DELETE CASCADE,
  tool_name TEXT NOT NULL,
  grant_id TEXT NOT NULL UNIQUE,
  installation_id TEXT NOT NULL,
  digest TEXT NOT NULL CHECK (length(digest)=64),
  connection_id TEXT NOT NULL,
  generation INTEGER NOT NULL CHECK (generation>0),
  grant_version INTEGER NOT NULL CHECK (grant_version>0),
  PRIMARY KEY(room_id,tool_name)
) STRICT;

-- Capturing the grant before approval invalidates a pending call across revoke and re-enable.
CREATE TABLE team_group_plugin_executions (
  execution_id TEXT PRIMARY KEY REFERENCES tool_executions(execution_id) ON DELETE CASCADE,
  grant_id TEXT NOT NULL REFERENCES team_group_plugin_grants(grant_id) ON DELETE CASCADE
) STRICT;
