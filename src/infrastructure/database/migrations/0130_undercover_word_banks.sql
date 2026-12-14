-- Model-generated themed word-pair banks for Undercover.
CREATE TABLE undercover_word_banks (
  bank_id TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  prompt TEXT NOT NULL CHECK (length(prompt) BETWEEN 1 AND 500),
  pairs TEXT NOT NULL CHECK (json_valid(pairs)),
  pair_count INTEGER NOT NULL CHECK (pair_count >= 8),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;
CREATE INDEX undercover_word_banks_by_created ON undercover_word_banks(created_at DESC);
