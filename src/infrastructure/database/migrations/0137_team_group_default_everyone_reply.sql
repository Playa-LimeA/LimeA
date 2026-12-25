UPDATE team_groups
SET reply_mode = '{"kind":"everyone"}'
WHERE reply_mode_revision = 0
  AND reply_mode IN ('{"kind":"member"}', '{"kind":"mentions"}');
