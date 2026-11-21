-- 输入框附件：草稿、暂存、入队与绑定到用户消息的附件快照。
-- 草稿的所有者键由主进程按页面文档代次生成；撤销后的所有者键不能再创建草稿或暂存。
CREATE TABLE attachment_drafts (
  draft_id TEXT PRIMARY KEY,
  owner_key TEXT NOT NULL CHECK (length(owner_key) BETWEEN 1 AND 128),
  target_session_id TEXT REFERENCES sessions(session_id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL CHECK (created_at >= 0)
) STRICT;
CREATE INDEX attachment_drafts_owner ON attachment_drafts(owner_key);

CREATE TABLE attachment_revoked_owners (
  owner_key TEXT PRIMARY KEY,
  revoked_at INTEGER NOT NULL CHECK (revoked_at >= 0)
) STRICT;

CREATE TABLE message_attachments (
  attachment_id TEXT PRIMARY KEY,
  state TEXT NOT NULL CHECK (state IN ('staged','queued','bound')),
  draft_id TEXT REFERENCES attachment_drafts(draft_id) ON DELETE CASCADE,
  input_id TEXT REFERENCES session_inputs(input_id) ON DELETE CASCADE,
  session_id TEXT REFERENCES sessions(session_id) ON DELETE CASCADE,
  message_id TEXT REFERENCES messages(message_id) ON DELETE CASCADE,
  ordinal INTEGER CHECK (ordinal IS NULL OR ordinal BETWEEN 0 AND 9),
  kind TEXT NOT NULL CHECK (kind IN ('image','text')),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 255),
  media_type TEXT NOT NULL CHECK (length(media_type) BETWEEN 1 AND 128),
  bytes INTEGER NOT NULL CHECK (bytes >= 0),
  image_json TEXT CHECK (image_json IS NULL OR json_valid(image_json)),
  text_content TEXT,
  omitted_at INTEGER CHECK (omitted_at IS NULL OR omitted_at >= 0),
  omitted_by_run_id TEXT,
  created_at INTEGER NOT NULL CHECK (created_at >= 0),
  CHECK ((kind = 'image' AND image_json IS NOT NULL AND text_content IS NULL)
      OR (kind = 'text' AND text_content IS NOT NULL AND image_json IS NULL)),
  CHECK ((state = 'staged' AND draft_id IS NOT NULL AND input_id IS NULL AND session_id IS NULL
          AND message_id IS NULL AND ordinal IS NULL)
      OR (state = 'queued' AND draft_id IS NULL AND input_id IS NOT NULL AND session_id IS NOT NULL
          AND message_id IS NULL AND ordinal IS NOT NULL)
      OR (state = 'bound' AND draft_id IS NULL AND input_id IS NULL AND session_id IS NOT NULL
          AND message_id IS NOT NULL AND ordinal IS NOT NULL)),
  CHECK (omitted_at IS NULL OR (state = 'bound' AND kind = 'image')),
  CHECK (omitted_by_run_id IS NULL OR omitted_at IS NOT NULL)
) STRICT;
CREATE UNIQUE INDEX message_attachments_message ON message_attachments(message_id, ordinal)
  WHERE message_id IS NOT NULL;
CREATE UNIQUE INDEX message_attachments_input ON message_attachments(input_id, ordinal)
  WHERE input_id IS NOT NULL;
CREATE INDEX message_attachments_draft ON message_attachments(draft_id)
  WHERE draft_id IS NOT NULL;
CREATE INDEX message_attachments_session ON message_attachments(session_id)
  WHERE session_id IS NOT NULL;

-- 入队时的有序附件 ID，只用于同键重试核对；派发与引导资格以附件行为准。
ALTER TABLE session_inputs ADD COLUMN attachment_ids TEXT
  CHECK (attachment_ids IS NULL OR json_valid(attachment_ids));
