-- Model-generated themed word banks for Draw & Guess.
CREATE TABLE draw_guess_word_banks (
  bank_id TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  prompt TEXT NOT NULL CHECK (length(prompt) BETWEEN 1 AND 500),
  words TEXT NOT NULL CHECK (json_valid(words)),
  word_count INTEGER NOT NULL CHECK (word_count >= 12),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;
CREATE INDEX draw_guess_word_banks_by_created ON draw_guess_word_banks(created_at DESC);
