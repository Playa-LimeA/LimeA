ALTER TABLE team_group_replies ADD COLUMN tool_snapshot TEXT
  CHECK(tool_snapshot IS NULL OR (json_valid(tool_snapshot) AND length(CAST(tool_snapshot AS BLOB)) <= 32768));
