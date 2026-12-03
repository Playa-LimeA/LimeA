-- 按插件记录是否允许在团队成员私聊中使用连接类插件工具，默认关闭。
CREATE TABLE plugin_team_direct_access (
  plugin_id TEXT PRIMARY KEY CHECK (length(plugin_id) BETWEEN 1 AND 128),
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  updated_at INTEGER NOT NULL CHECK (updated_at >= 0)
) STRICT;
