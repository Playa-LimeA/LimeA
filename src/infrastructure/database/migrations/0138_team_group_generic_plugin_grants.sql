-- 允许非连接类普通工具插件保存在部门群工具授权表中，保留已有连接插件授权与执行绑定。
CREATE TABLE team_group_plugin_grants_next (
  room_id TEXT NOT NULL REFERENCES team_groups(room_id) ON DELETE CASCADE,
  tool_name TEXT NOT NULL,
  grant_id TEXT NOT NULL UNIQUE,
  installation_id TEXT NOT NULL,
  digest TEXT NOT NULL CHECK (length(digest)=64),
  connection_id TEXT,
  generation INTEGER CHECK (generation IS NULL OR generation>0),
  grant_version INTEGER CHECK (grant_version IS NULL OR grant_version>0),
  CHECK (
    (connection_id IS NULL AND generation IS NULL AND grant_version IS NULL)
    OR (connection_id IS NOT NULL AND generation IS NOT NULL AND grant_version IS NOT NULL)
  ),
  PRIMARY KEY(room_id,tool_name)
) STRICT;

INSERT INTO team_group_plugin_grants_next(
  room_id, tool_name, grant_id, installation_id, digest, connection_id, generation, grant_version
)
SELECT room_id, tool_name, grant_id, installation_id, digest, connection_id, generation, grant_version
FROM team_group_plugin_grants;

CREATE TABLE team_group_plugin_executions_next (
  execution_id TEXT PRIMARY KEY REFERENCES tool_executions(execution_id) ON DELETE CASCADE,
  grant_id TEXT NOT NULL REFERENCES team_group_plugin_grants_next(grant_id) ON DELETE CASCADE
) STRICT;

INSERT INTO team_group_plugin_executions_next(execution_id, grant_id)
SELECT execution_id, grant_id
FROM team_group_plugin_executions;

DROP TABLE team_group_plugin_executions;
DROP TABLE team_group_plugin_grants;

ALTER TABLE team_group_plugin_grants_next RENAME TO team_group_plugin_grants;
ALTER TABLE team_group_plugin_executions_next RENAME TO team_group_plugin_executions;
