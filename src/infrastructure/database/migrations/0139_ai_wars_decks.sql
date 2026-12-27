CREATE TABLE ai_wars_decks (
  deck_id TEXT PRIMARY KEY CHECK (length(deck_id) = 36),
  hero TEXT NOT NULL CHECK (length(hero) BETWEEN 1 AND 32),
  name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 24),
  cards TEXT NOT NULL CHECK (
    json_valid(cards) AND json_type(cards) = 'array' AND json_array_length(cards) <= 30
  ),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;
