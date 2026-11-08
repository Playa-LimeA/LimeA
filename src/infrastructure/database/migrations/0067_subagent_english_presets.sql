-- Upgrade untouched built-in preset text to English. Preserve user-edited
-- values, custom presets, stable preset IDs and historical task snapshots.
UPDATE subagent_settings
SET settings_json = json_set(settings_json, '$.presets', json((
  SELECT json_group_array(json(
    CASE json_extract(value, '$.id')
      WHEN 'explore' THEN json_set(
        value,
        '$.name', CASE WHEN json_extract(value, '$.name') = '调研分析' THEN 'Research and analysis' ELSE json_extract(value, '$.name') END,
        '$.description', CASE WHEN json_extract(value, '$.description') = '查找资料、梳理现状，提供证据与结论。' THEN 'Find sources, map the current state, and back conclusions with evidence.' ELSE json_extract(value, '$.description') END,
        '$.instructions', CASE WHEN json_extract(value, '$.instructions') = '调查任务，提供具体证据与结论。' THEN 'Investigate the task and provide concrete evidence and conclusions.' ELSE json_extract(value, '$.instructions') END
      )
      WHEN 'review' THEN json_set(
        value,
        '$.name', CASE WHEN json_extract(value, '$.name') = '质量审查' THEN 'Quality review' ELSE json_extract(value, '$.name') END,
        '$.description', CASE WHEN json_extract(value, '$.description') = '检查问题与风险，核对结果与验证缺口。' THEN 'Check for issues and risks, verify results, and identify verification gaps.' ELSE json_extract(value, '$.description') END,
        '$.instructions', CASE WHEN json_extract(value, '$.instructions') = '优先发现可复现的问题、回归和验证缺口，提供文件位置与证据。' THEN 'Focus on finding reproducible issues, regressions, and verification gaps; provide file locations and evidence.' ELSE json_extract(value, '$.instructions') END
      )
      WHEN 'execute' THEN json_set(
        value,
        '$.name', CASE WHEN json_extract(value, '$.name') = '通用助手' THEN 'General assistant' ELSE json_extract(value, '$.name') END,
        '$.description', CASE WHEN json_extract(value, '$.description') = '处理综合任务，按需使用已授权的工具。' THEN 'Handle mixed tasks and use authorized tools as needed.' ELSE json_extract(value, '$.description') END,
        '$.instructions', CASE WHEN json_extract(value, '$.instructions') = '完成明确的子任务，核对文件最新内容，验证后报告改动与限制。' THEN 'Complete the scoped subtask, read the latest file contents, and report changes and limitations after verification.' ELSE json_extract(value, '$.instructions') END
      )
      ELSE value
    END
  ))
  FROM json_each(settings_json, '$.presets')
)))
WHERE EXISTS (
  SELECT 1 FROM json_each(settings_json, '$.presets')
  WHERE json_extract(value, '$.id') IN ('explore', 'review', 'execute')
);
