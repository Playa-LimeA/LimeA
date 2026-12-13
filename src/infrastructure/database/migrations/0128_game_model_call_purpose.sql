-- Widen game_model_calls.purpose so new built-in games do not need a migration per call kind.
CREATE TABLE game_model_calls_next (
  call_id TEXT PRIMARY KEY,
  match_id TEXT NOT NULL REFERENCES game_matches(match_id) ON DELETE CASCADE,
  round INTEGER NOT NULL CHECK (round >= 0),
  seat_id TEXT NOT NULL,
  purpose TEXT NOT NULL CHECK (length(purpose) BETWEEN 1 AND 32),
  status TEXT NOT NULL CHECK (status IN ('pending','sent','settled','failed','unknown')),
  usage TEXT CHECK (usage IS NULL OR json_valid(usage)),
  error_code TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;

INSERT INTO game_model_calls_next(call_id, match_id, round, seat_id, purpose, status, usage, error_code, created_at, updated_at)
SELECT call_id, match_id, round, seat_id, purpose, status, usage, error_code, created_at, updated_at
FROM game_model_calls;

DROP TABLE game_model_calls;
ALTER TABLE game_model_calls_next RENAME TO game_model_calls;
CREATE INDEX game_model_calls_by_match ON game_model_calls(match_id, created_at);
CREATE INDEX game_model_calls_open ON game_model_calls(status) WHERE status IN ('pending','sent');
