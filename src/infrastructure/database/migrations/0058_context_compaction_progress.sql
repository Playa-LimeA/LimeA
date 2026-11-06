-- 每次运行保留最近一次上下文整理进度，供重新打开会话和重启恢复。
CREATE TABLE context_compaction_progress (
  run_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  operation_id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK(revision>0),
  status TEXT NOT NULL CHECK(status IN ('running','completed','failed','cancelled','interrupted')),
  phase TEXT NOT NULL CHECK(phase IN ('preparing','freezing','material','index','publishing')),
  completed_batches INTEGER NOT NULL CHECK(completed_batches>=0),
  reused_batches INTEGER NOT NULL CHECK(reused_batches>=0 AND reused_batches<=completed_batches),
  updated_at INTEGER NOT NULL,
  job_id TEXT,
  FOREIGN KEY(run_id,session_id) REFERENCES runs(run_id,session_id),
  FOREIGN KEY(job_id,session_id) REFERENCES context_archive_jobs(job_id,session_id)
) STRICT;
