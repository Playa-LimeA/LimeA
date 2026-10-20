-- 用量统计：把按天/按模型聚合需要的字段从 payload 提升为标量列，历史数据回填一次。
-- 历史行没有用量记录，usage 各列保持 NULL，统计时按 0 处理。
ALTER TABLE model_attempts ADD COLUMN started_at INTEGER;
ALTER TABLE model_attempts ADD COLUMN model_id TEXT;
ALTER TABLE model_attempts ADD COLUMN input_tokens INTEGER;
ALTER TABLE model_attempts ADD COLUMN output_tokens INTEGER;
ALTER TABLE model_attempts ADD COLUMN reasoning_tokens INTEGER;
ALTER TABLE model_attempts ADD COLUMN cache_read_tokens INTEGER;
ALTER TABLE model_attempts ADD COLUMN cache_write_tokens INTEGER;
ALTER TABLE model_attempts ADD COLUMN total_tokens INTEGER;
UPDATE model_attempts SET
  started_at = CAST(json_extract(payload, '$.startedAt') AS INTEGER),
  model_id = json_extract(payload, '$.modelId');
CREATE INDEX model_attempts_usage_day ON model_attempts(finished_at);
