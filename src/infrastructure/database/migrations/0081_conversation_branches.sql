-- 发布后冻结。分支对话：创建时把截至选定消息的历史复制给新会话，由分支自己持有。
-- 来源会话与来源运行不设外键，来源归档或将来删除都不影响分支读取自己的记录。
CREATE TABLE conversation_branches (
  session_id TEXT PRIMARY KEY REFERENCES sessions(session_id) ON DELETE CASCADE,
  source_session_id TEXT NOT NULL,
  source_message_id TEXT NOT NULL,
  source_sequence INTEGER NOT NULL CHECK (source_sequence >= 1),
  created_at INTEGER NOT NULL CHECK (created_at >= 0)
) STRICT;
CREATE INDEX conversation_branches_source ON conversation_branches(source_session_id);

-- 分支复制出的运行及其最初来源运行。链式分支一律指向最初来源：工具执行记录不复制，
-- 始终归属最初运行，读取继承的工具结果、图片和运行观察都按这里授权。
CREATE TABLE conversation_branch_runs (
  run_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  source_run_id TEXT NOT NULL,
  FOREIGN KEY (run_id, session_id) REFERENCES runs(run_id, session_id) ON DELETE CASCADE
) STRICT;
CREATE INDEX conversation_branch_runs_source ON conversation_branch_runs(session_id, source_run_id);

-- 分支复制出的消息及其最初来源消息。工具执行记录指向最初消息，读取分块时据此核对归属。
CREATE TABLE conversation_branch_messages (
  message_id TEXT PRIMARY KEY REFERENCES messages(message_id) ON DELETE CASCADE,
  source_message_id TEXT NOT NULL
) STRICT;

-- 分支对继承图片的请求预算省略。原省略表按执行全局唯一，不能表达各会话各自的省略状态；
-- 创建分支时复制来源当时的省略，此后分支自己省略时写入这里。
CREATE TABLE conversation_branch_image_omissions (
  session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE,
  execution_id TEXT NOT NULL REFERENCES tool_executions(execution_id),
  omitted_by_run_id TEXT REFERENCES runs(run_id),
  created_at INTEGER NOT NULL CHECK (created_at >= 0),
  PRIMARY KEY (session_id, execution_id)
) STRICT;
