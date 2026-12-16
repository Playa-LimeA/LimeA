-- Murder-mystery script installs and per-match discussion lines.
CREATE TABLE mystery_script_installs (
  script_id TEXT NOT NULL CHECK (length(script_id) BETWEEN 1 AND 128),
  digest TEXT NOT NULL CHECK (length(digest) = 64),
  version TEXT NOT NULL CHECK (length(version) BETWEEN 1 AND 32),
  format INTEGER NOT NULL CHECK (format > 0),
  source TEXT NOT NULL CHECK (source IN ('builtin','market','import')),
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 80),
  broken INTEGER NOT NULL DEFAULT 0 CHECK (broken IN (0,1)),
  removed_at INTEGER,
  installed_at INTEGER NOT NULL,
  PRIMARY KEY (script_id, digest)
) STRICT;
CREATE INDEX mystery_script_installs_by_time ON mystery_script_installs(script_id, installed_at DESC);

-- Lines are written in the same transaction as the game action that produced them.
CREATE TABLE mystery_lines (
  match_id TEXT NOT NULL REFERENCES game_matches(match_id) ON DELETE CASCADE,
  line_no INTEGER NOT NULL CHECK (line_no > 0),
  action_sequence INTEGER NOT NULL CHECK (action_sequence > 0),
  step_id TEXT NOT NULL CHECK (length(step_id) BETWEEN 1 AND 64),
  scope TEXT NOT NULL CHECK (scope = 'public' OR scope GLOB 'group:[0-9]*'),
  seat_id TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('say','report','nudge','narrate','recite','note')),
  addressee TEXT,
  content TEXT NOT NULL CHECK (length(content) BETWEEN 1 AND 2000),
  status TEXT NOT NULL CHECK (status IN ('shown','dropped')),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (match_id, line_no)
) STRICT;
CREATE INDEX mystery_lines_by_step ON mystery_lines(match_id, step_id, line_no);
