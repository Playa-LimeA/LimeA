-- 输入任务与用户消息同事务保存；旧消息无需回填或改写。
CREATE TABLE message_input_contexts (
  message_id TEXT PRIMARY KEY REFERENCES messages(message_id) ON DELETE CASCADE,
  payload TEXT NOT NULL CHECK (json_valid(payload) AND length(CAST(payload AS BLOB)) <= 65536)
);
