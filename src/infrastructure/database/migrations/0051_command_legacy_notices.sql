-- 0050 merged old pending and suppressed states. Conservatively surface undelivered
-- legacy records once; never change their execution policy or wake a model run.
UPDATE command_executions
SET payload=json_set(payload,'$.legacyNotice',json('true'),'$.noticeReadAt',NULL,'$.revision',revision+1),
    revision=revision+1
WHERE notification IN ('pending','suppressed') AND delivery_run_id IS NULL
  AND json_extract(payload,'$.completionPolicy') IS NULL
  AND COALESCE(json_extract(payload,'$.noticeReadAt'),0)=0;
