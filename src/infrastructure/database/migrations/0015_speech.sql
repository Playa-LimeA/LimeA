-- MiniMax 配置、付费请求意图和可清理音频索引；重启不重放请求。
CREATE TABLE speech_settings (
  singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
  payload TEXT NOT NULL CHECK(json_valid(payload))
) STRICT;
CREATE TABLE speech_tasks (
  request_id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK(kind IN ('synthesis','upload','clone')),
  status TEXT NOT NULL CHECK(status IN ('running','succeeded','failed','cancelled','unknown')),
  input TEXT NOT NULL CHECK(json_valid(input)),
  result TEXT CHECK(result IS NULL OR json_valid(result)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;
CREATE TABLE speech_cache (
  cache_key TEXT PRIMARY KEY CHECK(length(cache_key) = 64),
  bytes INTEGER NOT NULL CHECK(bytes > 0 AND bytes <= 16777216),
  used_at INTEGER NOT NULL
) STRICT;
-- 自动朗读同一条答复至多准入一次，取消、失败或结果未知也不自动重试。
CREATE UNIQUE INDEX speech_auto_message ON speech_tasks(json_extract(input, '$.messageId'))
WHERE kind = 'synthesis' AND json_extract(input, '$.automatic') = 1;
