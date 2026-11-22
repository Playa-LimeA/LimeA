ALTER TABLE moments_settings ADD COLUMN respond_only INTEGER NOT NULL DEFAULT 0 CHECK(respond_only IN (0,1));

-- 与触发它的用户发言一起写入；领取时转为既有的生成任务。
CREATE TABLE moments_reactions (
  id INTEGER PRIMARY KEY,
  character_id TEXT NOT NULL REFERENCES moments_members(character_id) ON DELETE CASCADE,
  action TEXT NOT NULL CHECK(action IN ('comment','like')),
  post_id TEXT NOT NULL REFERENCES moments_posts(id) ON DELETE CASCADE,
  reply_to TEXT REFERENCES moments_comments(id) ON DELETE CASCADE,
  CHECK(reply_to IS NULL OR action='comment')
) STRICT;
