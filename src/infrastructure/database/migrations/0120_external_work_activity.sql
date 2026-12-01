CREATE INDEX external_work_runs_session ON external_work_runs(session_id);
CREATE UNIQUE INDEX external_work_run_generation ON external_work_runs(run_id,generation);

CREATE TABLE external_work_activities (
  activity_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  generation TEXT NOT NULL,
  item_id TEXT NOT NULL CHECK (length(item_id) BETWEEN 1 AND 512),
  summary TEXT NOT NULL CHECK (length(summary) BETWEEN 1 AND 1600),
  status TEXT NOT NULL CHECK (status IN ('started','completed','failed')),
  UNIQUE (run_id, generation, item_id),
  FOREIGN KEY (run_id,generation) REFERENCES external_work_runs(run_id,generation) ON DELETE CASCADE
) STRICT;
