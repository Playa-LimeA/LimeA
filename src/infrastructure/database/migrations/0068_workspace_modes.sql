-- 发布后冻结。工作区登记按会话模式分开：同一目录在各模式各有一份登记，
-- 列表、排序、归档和移除都只影响当前模式；workspaces 仍保存目录的唯一身份。
CREATE TABLE workspace_modes (
  workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id),
  conversation_mode TEXT NOT NULL CHECK (conversation_mode IN ('work', 'chat', 'learn')),
  sort_order INTEGER NOT NULL DEFAULT 0 CHECK (sort_order >= 0),
  added_at INTEGER NOT NULL CHECK (added_at >= 0),
  archived_at INTEGER,
  PRIMARY KEY (workspace_id, conversation_mode)
) STRICT;
CREATE INDEX workspace_modes_order ON workspace_modes(conversation_mode, archived_at, sort_order);

-- 回填：既有项目默认归入 Work，保持升级后的侧栏与排序不变。
INSERT INTO workspace_modes(workspace_id, conversation_mode, sort_order, added_at, archived_at)
SELECT workspace_id, 'work', sort_order, max(last_selected_at, 1), archived_at
FROM workspaces WHERE kind = 'project';

-- 其它模式只在该模式确实绑定过该项目的会话时建立登记，历史会话仍归在原项目下。
INSERT INTO workspace_modes(workspace_id, conversation_mode, sort_order, added_at)
SELECT w.workspace_id, s.conversation_mode, w.sort_order, max(w.last_selected_at, 1)
FROM workspaces w
JOIN sessions s ON s.workspace_id = w.workspace_id
WHERE w.kind = 'project' AND s.conversation_mode <> 'work'
GROUP BY w.workspace_id, s.conversation_mode
ON CONFLICT(workspace_id, conversation_mode) DO NOTHING;
