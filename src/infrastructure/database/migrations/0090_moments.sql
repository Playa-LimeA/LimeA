-- 朋友圈默认关闭。预览生成的模拟数据不进入正式资料库。
CREATE TABLE moments_settings (
  id INTEGER PRIMARY KEY CHECK(id=1),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
  pace TEXT NOT NULL DEFAULT 'regular' CHECK(pace IN ('quiet','regular','lively')),
  revision INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'ready' CHECK(status IN ('ready','no-model','failed')),
  next_at INTEGER NOT NULL DEFAULT 0
) STRICT;
INSERT INTO moments_settings(id) VALUES(1);
CREATE TABLE moments_members (
  character_id TEXT PRIMARY KEY REFERENCES character_library(character_id) ON DELETE CASCADE,
  joined INTEGER NOT NULL CHECK(joined IN (0,1))
) STRICT;
CREATE TABLE moments_cadences (
  character_id TEXT NOT NULL REFERENCES moments_members(character_id) ON DELETE CASCADE,
  action TEXT NOT NULL CHECK(action IN ('post','comment','like')),
  level TEXT NOT NULL CHECK(level IN ('off','low','medium','high')),
  due_at INTEGER,
  PRIMARY KEY(character_id,action)
) STRICT;
CREATE INDEX moments_due ON moments_cadences(due_at) WHERE due_at IS NOT NULL;
CREATE TABLE moments_posts (
  id TEXT PRIMARY KEY, author_id TEXT NOT NULL, author_name TEXT NOT NULL, text TEXT NOT NULL,
  created_at INTEGER NOT NULL, mentions TEXT NOT NULL CHECK(json_valid(mentions)),
  request_hash TEXT
) STRICT;
CREATE INDEX moments_feed ON moments_posts(created_at DESC,id DESC);
CREATE TABLE moments_comments (
  id TEXT PRIMARY KEY, post_id TEXT NOT NULL REFERENCES moments_posts(id) ON DELETE CASCADE,
  author_id TEXT NOT NULL, author_name TEXT NOT NULL, text TEXT NOT NULL,
  reply_to TEXT REFERENCES moments_comments(id), created_at INTEGER NOT NULL, request_hash TEXT
) STRICT;
CREATE INDEX moments_thread ON moments_comments(post_id,created_at,id);
CREATE INDEX moments_replies ON moments_comments(reply_to,author_id);
CREATE TABLE moments_likes (
  post_id TEXT NOT NULL REFERENCES moments_posts(id) ON DELETE CASCADE,
  author_id TEXT NOT NULL, author_name TEXT NOT NULL, created_at INTEGER NOT NULL,
  PRIMARY KEY(post_id,author_id)
) STRICT;
-- 模型请求之前记录意图，仅记录版本，不在此保存私聊、记忆正文或提示词。
CREATE TABLE moments_jobs (
  id TEXT PRIMARY KEY, character_id TEXT NOT NULL, action TEXT NOT NULL,
  post_id TEXT, reply_to TEXT, card_revision INTEGER NOT NULL, memory_stamp TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('claimed','publish','skip','no-model','failed','unknown')),
  created_at INTEGER NOT NULL
) STRICT;
CREATE UNIQUE INDEX moments_single_claim ON moments_jobs(state) WHERE state='claimed';
CREATE TRIGGER moments_member_removed AFTER DELETE ON moments_members BEGIN
  UPDATE moments_jobs SET state='skip' WHERE state='claimed' AND character_id=OLD.character_id;
  UPDATE moments_settings SET revision=revision+1 WHERE id=1;
END;
