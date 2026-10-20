CREATE TABLE character_settings (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  payload TEXT NOT NULL CHECK(json_valid(payload) AND length(CAST(payload AS BLOB))<=1048576)
) STRICT;
