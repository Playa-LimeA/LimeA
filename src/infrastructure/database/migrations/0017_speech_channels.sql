-- 保留旧凭据密文与绑定；此迁移不调用系统解密或供应商。
CREATE TABLE speech_channel_settings (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  payload TEXT NOT NULL CHECK(json_valid(payload))
) STRICT;
INSERT INTO speech_channel_settings
SELECT 1,json_object(
  'revision',json_extract(payload,'$.revision'),
  'enabled',json(CASE json_extract(payload,'$.config.enabled') WHEN 1 THEN 'true' ELSE 'false' END),
  'autoRead',json(CASE json_extract(payload,'$.config.autoRead') WHEN 1 THEN 'true' ELSE 'false' END),
  'streaming',json(CASE json_extract(payload,'$.config.streaming') WHEN 1 THEN 'true' ELSE 'false' END),
  'selectedProviderId','limea.minimax',
  'configurations',json_object('limea.minimax',json_object(
    'configurationId','limea.minimax.default','providerId','limea.minimax',
    'revision',json_extract(payload,'$.revision'),'schemaVersion',1,
    'options',json_remove(json_extract(payload,'$.config'),'$.enabled','$.autoRead','$.streaming'),
    'credentials',json_object('apiKey',json_extract(payload,'$.credential'))
  ))
) FROM speech_settings WHERE singleton=1;
ALTER TABLE speech_cache ADD COLUMN format TEXT NOT NULL DEFAULT 'mp3' CHECK(format IN ('mp3','wav'));
CREATE TABLE speech_tasks_new (
  request_id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK(kind IN ('synthesis','upload','clone','action')),
  status TEXT NOT NULL CHECK(status IN ('running','succeeded','failed','cancelled','unknown')),
  input TEXT NOT NULL CHECK(json_valid(input)),result TEXT CHECK(result IS NULL OR json_valid(result)),
  created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL
) STRICT;
INSERT INTO speech_tasks_new SELECT * FROM speech_tasks;
DROP TABLE speech_tasks;
ALTER TABLE speech_tasks_new RENAME TO speech_tasks;
CREATE UNIQUE INDEX speech_auto_message ON speech_tasks(json_extract(input,'$.messageId'))
WHERE kind='synthesis' AND json_extract(input,'$.automatic')=1;
CREATE TABLE speech_voices_new (
  provider_id TEXT NOT NULL,credential_scope TEXT NOT NULL,
  voice_id TEXT NOT NULL CHECK(length(voice_id) BETWEEN 1 AND 256),name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('system','cloned','generated','other')),
  description TEXT NOT NULL CHECK(json_valid(description)),created_time TEXT,
  available INTEGER NOT NULL CHECK(available IN (0,1)),updated_at INTEGER NOT NULL,
  PRIMARY KEY(provider_id,credential_scope,voice_id),
  FOREIGN KEY(provider_id,credential_scope) REFERENCES speech_voice_catalogs(provider_id,credential_scope)
) STRICT;
INSERT INTO speech_voices_new SELECT * FROM speech_voices;
DROP TABLE speech_voices;
ALTER TABLE speech_voices_new RENAME TO speech_voices;

CREATE TABLE speech_file_references (
  reference TEXT PRIMARY KEY,provider_id TEXT NOT NULL,path TEXT NOT NULL,
  bytes INTEGER NOT NULL CHECK(bytes>0 AND bytes<=20971520),modified_at REAL NOT NULL,created_at INTEGER NOT NULL
) STRICT;
