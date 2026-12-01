ALTER TABLE team_work_selections ADD COLUMN external_choice TEXT
  CHECK (external_choice IS NULL OR (permission_override='full' AND json_valid(external_choice)));
ALTER TABLE team_work_tasks ADD COLUMN external_choice TEXT
  CHECK (external_choice IS NULL OR (permission_mode='full' AND json_valid(external_choice)));

CREATE TABLE team_work_external_defaults (
  character_id TEXT PRIMARY KEY,
  choice TEXT NOT NULL CHECK (json_valid(choice))
) STRICT;

CREATE TABLE external_work_authorizations (
  authorization_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL UNIQUE REFERENCES runs(run_id) ON DELETE CASCADE
) STRICT;

CREATE TABLE external_work_sessions (
  session_id TEXT PRIMARY KEY REFERENCES sessions(session_id) ON DELETE CASCADE,
  binding TEXT NOT NULL CHECK (json_valid(binding)),
  native_session_id TEXT
) STRICT;

CREATE TABLE external_work_runs (
  run_id TEXT PRIMARY KEY REFERENCES runs(run_id) ON DELETE CASCADE,
  session_id TEXT NOT NULL REFERENCES external_work_sessions(session_id) ON DELETE CASCADE,
  project_key TEXT NOT NULL,
  generation TEXT UNIQUE,
  launch_intended_at INTEGER,
  process_identity TEXT,
  prompt_intended_at INTEGER,
  native_turn_id TEXT,
  stop_requested_at INTEGER,
  native_terminal TEXT CHECK (native_terminal IN ('completed','cancelled','failed')),
  exit_evidence TEXT CHECK (exit_evidence IN ('tree-exited','not-started','system-restarted')),
  CHECK ((generation IS NULL)=(launch_intended_at IS NULL)),
  CHECK (generation IS NOT NULL OR (process_identity IS NULL AND exit_evidence IS NULL
    AND native_terminal IS NULL AND prompt_intended_at IS NULL))
) STRICT;
CREATE UNIQUE INDEX external_work_project_active ON external_work_runs(project_key)
  WHERE generation IS NOT NULL AND exit_evidence IS NULL;

CREATE TRIGGER external_work_keep_active_claim BEFORE DELETE ON external_work_runs
  WHEN OLD.generation IS NOT NULL AND OLD.exit_evidence IS NULL
BEGIN
  SELECT RAISE(ABORT, 'external-work-exit-unconfirmed');
END;

CREATE TABLE external_work_approvals (
  approval_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES external_work_runs(run_id) ON DELETE CASCADE,
  generation TEXT NOT NULL,
  request_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('command','file','network','permission','tool')),
  summary TEXT NOT NULL,
  digest TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending','decided','responding','settled','unknown','expired')),
  decision TEXT CHECK (decision IN ('allow','deny','cancel')),
  UNIQUE (run_id, generation, request_id)
) STRICT;
CREATE INDEX external_work_approval_run ON external_work_approvals(run_id,state);
