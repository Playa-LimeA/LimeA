CREATE TABLE conversation_characters (
  session_id TEXT PRIMARY KEY REFERENCES sessions(session_id) ON DELETE CASCADE,
  character_id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK(revision > 0),
  activated TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(activated))
) STRICT;
-- Development-only migration: existing test conversations belong to Limia.
INSERT INTO conversation_characters(session_id, character_id, revision)
SELECT session_id, 'builtin:limia', 1 FROM sessions;
CREATE TABLE run_characters (
  run_id TEXT PRIMARY KEY REFERENCES runs(run_id) ON DELETE CASCADE,
  snapshot TEXT NOT NULL CHECK(json_valid(snapshot))
) STRICT;
