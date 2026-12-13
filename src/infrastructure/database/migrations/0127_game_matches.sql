-- Game center matches. Tables are shared by every built-in game; rule state lives in a JSON snapshot.
CREATE TABLE game_matches (
  match_id TEXT PRIMARY KEY,
  game TEXT NOT NULL CHECK (length(game) BETWEEN 1 AND 64),
  rule_version INTEGER NOT NULL CHECK (rule_version > 0),
  status TEXT NOT NULL CHECK (status IN ('active','paused','finished','abandoned','incompatible')),
  options TEXT NOT NULL CHECK (json_valid(options)),
  sequence INTEGER NOT NULL CHECK (sequence >= 0),
  state TEXT NOT NULL CHECK (json_valid(state)),
  result TEXT CHECK (result IS NULL OR json_valid(result)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;
CREATE INDEX game_matches_by_game ON game_matches(game, updated_at DESC);

CREATE TABLE game_seats (
  match_id TEXT NOT NULL REFERENCES game_matches(match_id) ON DELETE CASCADE,
  seat_id TEXT NOT NULL,
  position INTEGER NOT NULL CHECK (position >= 0),
  kind TEXT NOT NULL CHECK (kind IN ('user','character')),
  character_id TEXT,
  character_revision INTEGER,
  display_name TEXT NOT NULL,
  PRIMARY KEY (match_id, seat_id),
  CHECK ((kind = 'user' AND character_id IS NULL) OR (kind = 'character' AND character_id IS NOT NULL))
) STRICT;

-- Append-only action log. client_action_id deduplicates retried submissions.
CREATE TABLE game_actions (
  match_id TEXT NOT NULL REFERENCES game_matches(match_id) ON DELETE CASCADE,
  sequence INTEGER NOT NULL CHECK (sequence > 0),
  seat_id TEXT,
  actor TEXT NOT NULL CHECK (actor IN ('user','character','system')),
  action TEXT NOT NULL CHECK (json_valid(action)),
  events TEXT NOT NULL CHECK (json_valid(events)),
  client_action_id TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (match_id, sequence)
) STRICT;
CREATE UNIQUE INDEX game_actions_client_id ON game_actions(match_id, client_action_id)
  WHERE client_action_id IS NOT NULL;

CREATE TABLE game_model_calls (
  call_id TEXT PRIMARY KEY,
  match_id TEXT NOT NULL REFERENCES game_matches(match_id) ON DELETE CASCADE,
  round INTEGER NOT NULL CHECK (round >= 0),
  seat_id TEXT NOT NULL,
  purpose TEXT NOT NULL CHECK (purpose IN ('draw','extra','look','chat','remark')),
  status TEXT NOT NULL CHECK (status IN ('pending','sent','settled','failed','unknown')),
  usage TEXT CHECK (usage IS NULL OR json_valid(usage)),
  error_code TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;
CREATE INDEX game_model_calls_by_match ON game_model_calls(match_id, created_at);
CREATE INDEX game_model_calls_open ON game_model_calls(status) WHERE status IN ('pending','sent');

-- Drawings: one row per (round, kind, segment). AI drawings append a segment per extra stroke batch.
CREATE TABLE game_assets (
  match_id TEXT NOT NULL REFERENCES game_matches(match_id) ON DELETE CASCADE,
  round INTEGER NOT NULL CHECK (round >= 0),
  kind TEXT NOT NULL CHECK (length(kind) BETWEEN 1 AND 32),
  segment INTEGER NOT NULL CHECK (segment >= 0),
  data TEXT NOT NULL CHECK (json_valid(data)),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (match_id, round, kind, segment)
) STRICT;

CREATE TABLE game_chat (
  message_id TEXT PRIMARY KEY,
  match_id TEXT NOT NULL REFERENCES game_matches(match_id) ON DELETE CASCADE,
  round INTEGER NOT NULL CHECK (round >= 0),
  seat_id TEXT NOT NULL,
  content TEXT NOT NULL CHECK (length(content) <= 400),
  status TEXT NOT NULL CHECK (status IN ('shown','hidden-answer','dropped-pace','dropped-blocked')),
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX game_chat_by_match ON game_chat(match_id, created_at);
