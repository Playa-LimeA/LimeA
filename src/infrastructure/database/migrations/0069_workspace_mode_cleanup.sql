-- 发布后冻结。0068 回填把已移除（visible=0）的项目也登记进了各模式，
-- 这类登记既不出现在项目列表，也无法在归档页恢复，这里清掉。
DELETE FROM workspace_modes
WHERE workspace_id IN (SELECT workspace_id FROM workspaces WHERE visible = 0);

-- 0068 的回填与运行期按模式查会话都依赖该列，0004 只加了列未建索引。
CREATE INDEX IF NOT EXISTS sessions_workspace ON sessions(workspace_id);
