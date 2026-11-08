-- 发布后冻结。清单解析失败的插件不再让整份配置失效：
-- 原始记录单独存放，读取时逐条容错，保存时只写合法记录、不改隔离区。
ALTER TABLE plugin_settings ADD COLUMN quarantine TEXT NOT NULL DEFAULT '[]'
  CHECK(json_valid(quarantine) AND length(CAST(quarantine AS BLOB)) <= 1048576);
