-- 发布后冻结。正文与可见推理是有序分块；messages.content 只保留正文兼容投影。
CREATE TABLE message_parts (
  message_id TEXT NOT NULL REFERENCES messages(message_id),
  part_id TEXT NOT NULL CHECK (length(part_id) BETWEEN 1 AND 192),
  ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
  kind TEXT NOT NULL CHECK (kind IN ('text', 'reasoning')),
  content TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('streaming', 'complete', 'cancelled', 'failed', 'truncated', 'interrupted')),
  started_at INTEGER NOT NULL CHECK (started_at >= 0),
  ended_at INTEGER CHECK (ended_at >= started_at),
  PRIMARY KEY (message_id, part_id),
  UNIQUE (message_id, ordinal),
  CHECK ((state = 'streaming' AND ended_at IS NULL) OR (state <> 'streaming' AND ended_at IS NOT NULL))
) STRICT;

-- 旧消息只含正文；标识、原文、版本与顺序保持不变，空占位不制造空分块。
INSERT INTO message_parts(message_id, part_id, ordinal, kind, content, state, started_at, ended_at)
SELECT messages.message_id, messages.message_id || ':text:0', 0, 'text', messages.content,
  CASE
    WHEN messages.status = 'partial' THEN 'streaming'
    WHEN messages.status = 'complete' THEN 'complete'
    WHEN runs.status = 'cancelled' THEN 'cancelled'
    WHEN runs.status = 'failed' THEN 'failed'
    ELSE 'interrupted'
  END,
  messages.created_at,
  CASE WHEN messages.status = 'partial' THEN NULL ELSE messages.updated_at END
FROM messages JOIN runs ON messages.run_id = runs.run_id
WHERE messages.content <> '';
