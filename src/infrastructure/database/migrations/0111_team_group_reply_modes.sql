ALTER TABLE team_groups ADD COLUMN reply_mode TEXT NOT NULL DEFAULT '{"kind":"mentions"}'
  CHECK(json_valid(reply_mode));
ALTER TABLE team_groups ADD COLUMN reply_mode_revision INTEGER NOT NULL DEFAULT 0
  CHECK(reply_mode_revision>=0);
ALTER TABLE team_group_batches ADD COLUMN pending_route TEXT
  CHECK(pending_route IS NULL OR json_valid(pending_route));
