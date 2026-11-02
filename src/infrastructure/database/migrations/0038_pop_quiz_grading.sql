-- 批改与角色显示名随抽查持久保存；未完成批改的状态从运行终态核对。
ALTER TABLE tool_questions ADD COLUMN quiz_grades_json TEXT
  CHECK (quiz_grades_json IS NULL OR (json_valid(quiz_grades_json) AND length(CAST(quiz_grades_json AS BLOB)) <= 65536));
ALTER TABLE tool_questions ADD COLUMN quiz_reviewer_name TEXT NOT NULL DEFAULT 'LimeA'
  CHECK (length(quiz_reviewer_name) BETWEEN 1 AND 80);
