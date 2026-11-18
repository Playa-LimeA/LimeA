-- Session-scoped user input queue and in-run steering. Inputs are facts of their own;
-- they are not copied into assistant text or tool results.
CREATE TABLE session_input_queues (
  session_id TEXT PRIMARY KEY REFERENCES sessions(session_id) ON DELETE CASCADE,
  paused INTEGER NOT NULL DEFAULT 0 CHECK(paused IN (0,1)),
  pause_reason TEXT CHECK(pause_reason IS NULL OR pause_reason IN ('stopped','failed','cancelled','restart','model-unavailable','dispatch-failed')),
  generation INTEGER NOT NULL DEFAULT 0,
  next_sequence INTEGER NOT NULL DEFAULT 1,
  revision INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE session_inputs (
  input_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE,
  sequence INTEGER NOT NULL,
  request_key TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  content TEXT NOT NULL,
  input_context TEXT CHECK(input_context IS NULL OR json_valid(input_context)),
  plugin_tool TEXT,
  model_selection TEXT CHECK(model_selection IS NULL OR json_valid(model_selection)),
  reasoning_level TEXT,
  state TEXT NOT NULL CHECK(state IN ('queued','editing','steering','frozen','requested','delivered','dispatched','deleted')),
  target_run_id TEXT REFERENCES runs(run_id) ON DELETE SET NULL,
  run_id TEXT REFERENCES runs(run_id) ON DELETE CASCADE,
  step_id TEXT,
  before_part_ordinal INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(session_id, sequence),
  UNIQUE(session_id, request_key)
);
CREATE INDEX session_inputs_pending ON session_inputs(session_id, state, sequence);
CREATE INDEX session_inputs_target ON session_inputs(target_run_id, state);
CREATE INDEX session_inputs_run ON session_inputs(run_id, step_id);
