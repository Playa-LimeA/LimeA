-- Add concise discovery descriptions to legacy built-in presets only.
-- Long instructions and historical task snapshots remain unchanged.
UPDATE subagent_settings
SET settings_json = json_set(settings_json, '$.presets', json((
  SELECT json_group_array(json(
    CASE
      WHEN json_type(value, '$.description') IS NULL AND json_extract(value, '$.id') = 'explore'
        THEN json_set(value, '$.description', '查找资料、梳理现状，提供证据与结论。')
      WHEN json_type(value, '$.description') IS NULL AND json_extract(value, '$.id') = 'review'
        THEN json_set(value, '$.description', '检查问题与风险，核对结果与验证缺口。')
      WHEN json_type(value, '$.description') IS NULL AND json_extract(value, '$.id') = 'execute'
        THEN json_set(value, '$.description', '处理综合任务，按需使用已授权的工具。')
      ELSE value
    END
  ))
  FROM json_each(settings_json, '$.presets')
)))
WHERE EXISTS (
  SELECT 1 FROM json_each(settings_json, '$.presets')
  WHERE json_type(value, '$.description') IS NULL
    AND json_extract(value, '$.id') IN ('explore', 'review', 'execute')
);
