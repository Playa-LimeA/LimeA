CREATE TABLE user_terminals (
  terminal_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  value TEXT NOT NULL CHECK(json_valid(value))
);
CREATE INDEX user_terminals_session ON user_terminals(session_id, created_at);
