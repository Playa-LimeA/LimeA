-- 清除未绑定账号的旧开关，保存用户对当前连接与插件安装的明确许可。
DROP TABLE plugin_team_direct_access;

CREATE TABLE plugin_team_direct_access (
  plugin_id TEXT PRIMARY KEY CHECK (length(plugin_id) BETWEEN 1 AND 128),
  installation_id TEXT NOT NULL CHECK (length(installation_id) = 36),
  digest TEXT NOT NULL CHECK (length(digest) = 64),
  connection_id TEXT NOT NULL CHECK (length(connection_id) = 36),
  generation INTEGER NOT NULL CHECK (generation > 0),
  grant_version INTEGER NOT NULL CHECK (grant_version > 0)
) STRICT;
