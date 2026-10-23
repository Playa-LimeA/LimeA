CREATE TABLE character_library (
  character_id TEXT PRIMARY KEY,
  latest_revision INTEGER NOT NULL CHECK(latest_revision > 0)
) STRICT;
CREATE TABLE character_revisions (
  character_id TEXT NOT NULL REFERENCES character_library(character_id) ON DELETE CASCADE,
  revision INTEGER NOT NULL CHECK(revision > 0),
  summary TEXT NOT NULL CHECK(json_valid(summary)),
  runtime TEXT NOT NULL CHECK(json_valid(runtime)),
  archive BLOB NOT NULL,
  PRIMARY KEY(character_id, revision)
) STRICT;
CREATE TABLE character_library_state (
  singleton INTEGER PRIMARY KEY CHECK(singleton = 1)
) STRICT;
