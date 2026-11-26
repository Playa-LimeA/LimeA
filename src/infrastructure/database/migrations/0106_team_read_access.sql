CREATE TABLE team_read_access (
  character_id TEXT PRIMARY KEY REFERENCES character_library(character_id) ON DELETE CASCADE,
  directory TEXT,
  directory_identity TEXT,
  permission_mode TEXT CHECK (permission_mode IN ('request', 'auto', 'full')),
  revision INTEGER NOT NULL CHECK (revision > 0),
  CHECK ((directory IS NULL AND directory_identity IS NULL)
    OR (directory IS NOT NULL AND length(directory) BETWEEN 1 AND 4096
      AND directory_identity IS NOT NULL AND length(directory_identity) BETWEEN 1 AND 180))
) STRICT;
