-- 插件安装状态独立保存；保留旧修订号，之后各自进行版本冲突检查。
CREATE TABLE plugin_settings (
  singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
  payload TEXT NOT NULL CHECK(json_valid(payload) AND length(CAST(payload AS BLOB)) <= 1048576)
) STRICT;

INSERT INTO plugin_settings(singleton, payload)
SELECT singleton, json_object(
  'revision', json_extract(payload, '$.revision'),
  'plugins', json_extract(payload, '$.plugins')
)
FROM web_search_settings;

UPDATE web_search_settings SET payload = json_remove(payload, '$.plugins');
