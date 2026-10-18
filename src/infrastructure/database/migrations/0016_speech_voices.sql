-- 音色引用由供应商与 voice_id 构成；凭据作用域只隔离账号的本地列表。
CREATE TABLE speech_voice_catalogs (
  provider_id TEXT NOT NULL,
  credential_scope TEXT NOT NULL CHECK(length(credential_scope) = 64),
  refreshed_at INTEGER NOT NULL,
  PRIMARY KEY(provider_id, credential_scope)
) STRICT;
CREATE TABLE speech_voices (
  provider_id TEXT NOT NULL,
  credential_scope TEXT NOT NULL,
  voice_id TEXT NOT NULL CHECK(length(voice_id) BETWEEN 1 AND 256),
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('system', 'cloned', 'generated')),
  description TEXT NOT NULL CHECK(json_valid(description)),
  created_time TEXT,
  available INTEGER NOT NULL CHECK(available IN (0, 1)),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(provider_id, credential_scope, voice_id),
  FOREIGN KEY(provider_id, credential_scope) REFERENCES speech_voice_catalogs(provider_id, credential_scope)
) STRICT;
