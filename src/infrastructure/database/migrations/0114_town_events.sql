-- 小镇随机事件宿主设置默认关闭；润色模型请求之前先记录意图，不保存私聊、记忆或提示词。
CREATE TABLE town_event_settings (
  id INTEGER PRIMARY KEY CHECK(id=1),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
  daily_polish_limit INTEGER NOT NULL DEFAULT 3 CHECK(daily_polish_limit BETWEEN 0 AND 5),
  revision INTEGER NOT NULL DEFAULT 0
) STRICT;
INSERT INTO town_event_settings(id) VALUES(1);
CREATE TABLE town_event_polish_jobs (
  id TEXT PRIMARY KEY,
  event_key TEXT NOT NULL UNIQUE,
  plugin_digest TEXT NOT NULL,
  participant_stamps TEXT NOT NULL CHECK(json_valid(participant_stamps)),
  local_day TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('claimed','polished','fallback','no-model','skip','failed','unknown')),
  polished_text TEXT,
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX town_event_polish_jobs_day ON town_event_polish_jobs(local_day, state);
