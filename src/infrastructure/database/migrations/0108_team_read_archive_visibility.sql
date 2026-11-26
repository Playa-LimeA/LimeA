ALTER TABLE context_archive_jobs ADD COLUMN model_visible INTEGER NOT NULL DEFAULT 1
  CHECK (model_visible IN (0, 1));

-- Old jobs at or after a private Read may include its result or inherit an affected root page.
WITH first_read AS MATERIALIZED (
  SELECT m.session_id, min(m.sequence) AS sequence
  FROM tool_executions t JOIN messages m USING (message_id)
  WHERE m.session_id GLOB 'team-dm-*' AND t.name = 'Read' AND t.status = 'succeeded'
    AND json_extract(t.result_json, '$.type') = 'text'
  GROUP BY m.session_id
)
UPDATE context_archive_jobs AS j SET model_visible = 0
WHERE j.through_sequence >= (SELECT r.sequence FROM first_read r WHERE r.session_id = j.session_id);

-- The summary may be a copy of the old root page or a later summary derived from it.
DELETE FROM context_compactions AS c
WHERE EXISTS (
  SELECT 1 FROM context_archive_jobs j
  WHERE j.session_id = c.session_id AND j.model_visible = 0 AND j.through_sequence <= c.through_sequence
);
