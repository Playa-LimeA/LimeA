-- 发送意图跨取消和重启保留，按开始发送时的设备本地自然日计费。
ALTER TABLE town_event_polish_jobs ADD COLUMN dispatch_day TEXT;
-- 旧版本无法区分已发送和未发送的占位或取消，保守计入已有用量。
UPDATE town_event_polish_jobs
SET dispatch_day = local_day
WHERE state IN ('claimed', 'polished', 'failed', 'unknown', 'skip');
CREATE INDEX town_event_polish_jobs_dispatch_day ON town_event_polish_jobs(dispatch_day)
WHERE dispatch_day IS NOT NULL;
