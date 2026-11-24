CREATE TABLE team_work_questions (
  parent_question_id TEXT PRIMARY KEY REFERENCES tool_questions(question_id) ON DELETE CASCADE,
  task_id TEXT NOT NULL REFERENCES team_work_tasks(task_id) ON DELETE CASCADE,
  child_question_id TEXT UNIQUE REFERENCES tool_questions(question_id) ON DELETE SET NULL,
  role_answers_json TEXT CHECK (role_answers_json IS NULL OR json_valid(role_answers_json)),
  answer_sources_json TEXT CHECK (answer_sources_json IS NULL OR json_valid(answer_sources_json)),
  CHECK (child_question_id IS NULL OR child_question_id <> parent_question_id)
) STRICT;
CREATE INDEX team_work_questions_task ON team_work_questions(task_id);
