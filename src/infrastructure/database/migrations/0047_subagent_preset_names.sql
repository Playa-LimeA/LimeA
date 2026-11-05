-- Rename only the original preset names. Preserve custom names, configuration,
-- stable preset IDs and all historical task snapshots.
UPDATE subagent_settings
SET settings_json = json_set(settings_json, '$.presets', json((
  SELECT json_group_array(json(
    CASE
      WHEN json_extract(value, '$.id') = 'explore' AND json_extract(value, '$.name') = '探索'
        THEN json_set(value, '$.name', '调研分析')
      WHEN json_extract(value, '$.id') = 'review' AND json_extract(value, '$.name') = '审查'
        THEN json_set(value, '$.name', '质量审查')
      WHEN json_extract(value, '$.id') = 'execute' AND json_extract(value, '$.name') = '执行'
        THEN json_set(value, '$.name', '通用助手')
      ELSE value
    END
  ))
  FROM json_each(settings_json, '$.presets')
)))
WHERE EXISTS (
  SELECT 1 FROM json_each(settings_json, '$.presets')
  WHERE (json_extract(value, '$.id') = 'explore' AND json_extract(value, '$.name') = '探索')
     OR (json_extract(value, '$.id') = 'review' AND json_extract(value, '$.name') = '审查')
     OR (json_extract(value, '$.id') = 'execute' AND json_extract(value, '$.name') = '执行')
);
