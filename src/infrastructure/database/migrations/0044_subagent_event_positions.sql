-- Anchor runtime observations to their actual position in the assistant output.
-- Existing observations have no reliable position; replay them as historical notes at the end.
ALTER TABLE subagent_events ADD COLUMN before_part_ordinal INTEGER
  CHECK(before_part_ordinal IS NULL OR before_part_ordinal >= 0);
