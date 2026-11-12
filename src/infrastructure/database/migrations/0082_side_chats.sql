-- 发布后冻结。侧边聊天：每个主会话至多一个侧聊会话，侧聊历史由侧聊会话自己持有。
-- 主会话删除时侧聊归属一并删除；侧聊会话行本身随主会话的删除流程处理。
CREATE TABLE side_chats (
  parent_session_id TEXT PRIMARY KEY REFERENCES sessions(session_id) ON DELETE CASCADE,
  side_session_id TEXT NOT NULL UNIQUE REFERENCES sessions(session_id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL CHECK (created_at >= 0),
  CHECK (parent_session_id <> side_session_id)
) STRICT;

-- 侧聊每轮的引用范围：本轮可读主会话截至 through_sequence（含）的记录，focus_message_id
-- 是用户选中的主聊消息（直接输入时为空）。运行准入时写入，组装模型请求时据此截断主聊。
CREATE TABLE side_chat_turns (
  run_id TEXT PRIMARY KEY,
  side_session_id TEXT NOT NULL REFERENCES side_chats(side_session_id) ON DELETE CASCADE,
  parent_session_id TEXT NOT NULL,
  focus_message_id TEXT,
  through_sequence INTEGER NOT NULL CHECK (through_sequence >= 0),
  created_at INTEGER NOT NULL CHECK (created_at >= 0),
  FOREIGN KEY (run_id, side_session_id) REFERENCES runs(run_id, session_id) ON DELETE CASCADE
) STRICT;
CREATE INDEX side_chat_turns_session ON side_chat_turns(side_session_id, created_at);
