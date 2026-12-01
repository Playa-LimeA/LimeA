CREATE TABLE team_member_onboarding (
  character_id TEXT PRIMARY KEY,
  input_id TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL
) STRICT;
