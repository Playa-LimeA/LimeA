-- 用户确认阅读结果后才允许批改工具返回；确认事实随抽查持久保存。
ALTER TABLE tool_questions ADD COLUMN quiz_continued_at INTEGER
  CHECK (quiz_continued_at IS NULL OR quiz_continued_at >= 0);
