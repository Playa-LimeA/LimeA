-- 只记录每次图片工具执行在上下文中的省略决定，不修改原工具结果或图片快照。
CREATE TABLE image_context_omissions (
  execution_id TEXT PRIMARY KEY REFERENCES tool_executions(execution_id),
  session_id TEXT NOT NULL REFERENCES sessions(session_id),
  omitted_by_run_id TEXT NOT NULL REFERENCES runs(run_id),
  reason TEXT NOT NULL CHECK (reason = 'request-budget'),
  created_at INTEGER NOT NULL CHECK (created_at >= 0)
) STRICT;
CREATE INDEX image_context_omissions_session ON image_context_omissions(session_id);
