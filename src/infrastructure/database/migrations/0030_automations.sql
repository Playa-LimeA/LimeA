-- 定时任务：任务定义与触发台账；发布后冻结。
-- automations 是定义 + 调度状态（claim/重试/生命周期），automation_runs 是每次触发的
-- 幂等台账（runId = automationId:scheduledAt / automationId:manual:uuid），删除定义时级联清理。
CREATE TABLE automations (
  automation_id TEXT PRIMARY KEY,
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
  prompt TEXT NOT NULL CHECK (length(prompt) BETWEEN 1 AND 8000),
  cron_expr TEXT NOT NULL CHECK (length(cron_expr) BETWEEN 1 AND 64),
  schedule_rule TEXT CHECK (schedule_rule IS NULL OR (json_valid(schedule_rule) AND length(CAST(schedule_rule AS BLOB)) <= 1024)),
  workspace_id TEXT CHECK (workspace_id IS NULL OR length(workspace_id) BETWEEN 1 AND 128),
  permission_mode TEXT NOT NULL CHECK (permission_mode IN ('request','auto','full')),
  origin TEXT NOT NULL CHECK (origin IN ('page','chat')),
  recurring INTEGER NOT NULL CHECK (recurring IN (0,1)),
  max_runs INTEGER CHECK (max_runs IS NULL OR max_runs BETWEEN 1 AND 1000),
  end_at INTEGER CHECK (end_at IS NULL OR end_at > 0),
  run_count INTEGER NOT NULL CHECK (run_count >= 0),
  lifecycle_status TEXT NOT NULL CHECK (lifecycle_status IN ('active','paused','completed','failed')),
  next_run_at INTEGER CHECK (next_run_at IS NULL OR next_run_at > 0),
  last_run_at INTEGER CHECK (last_run_at IS NULL OR last_run_at > 0),
  dispatch_status TEXT NOT NULL CHECK (dispatch_status IN ('idle','claimed','dispatched','failed_to_dispatch')),
  dispatch_attempts INTEGER NOT NULL CHECK (dispatch_attempts >= 0),
  retry_at INTEGER CHECK (retry_at IS NULL OR retry_at > 0),
  last_error TEXT CHECK (last_error IS NULL OR length(last_error) <= 2048),
  created_at INTEGER NOT NULL CHECK (created_at > 0),
  updated_at INTEGER NOT NULL CHECK (updated_at > 0),
  CHECK ((recurring = 1 AND max_runs IS NULL) OR (recurring = 0 AND max_runs IS NOT NULL))
) STRICT;

CREATE TABLE automation_runs (
  run_id TEXT PRIMARY KEY,
  automation_id TEXT NOT NULL REFERENCES automations(automation_id) ON DELETE CASCADE,
  trigger_kind TEXT NOT NULL CHECK (trigger_kind IN ('schedule','manual')),
  scheduled_at INTEGER CHECK (scheduled_at IS NULL OR scheduled_at > 0),
  dispatch_status TEXT NOT NULL CHECK (dispatch_status IN ('claimed','dispatched','failed_to_dispatch','skipped')),
  outcome TEXT CHECK (outcome IS NULL OR outcome IN ('running','succeeded','failed','stopped')),
  session_id TEXT CHECK (session_id IS NULL OR length(session_id) BETWEEN 1 AND 192),
  error TEXT CHECK (error IS NULL OR length(error) <= 2048),
  attempts INTEGER NOT NULL CHECK (attempts >= 0),
  created_at INTEGER NOT NULL CHECK (created_at > 0),
  updated_at INTEGER NOT NULL CHECK (updated_at > 0),
  CHECK ((trigger_kind = 'schedule' AND scheduled_at IS NOT NULL) OR (trigger_kind = 'manual' AND scheduled_at IS NULL)),
  CHECK ((dispatch_status = 'claimed' AND outcome IS NULL) OR dispatch_status <> 'claimed'),
  CHECK ((outcome = 'running' AND session_id IS NOT NULL) OR outcome IS NULL OR outcome <> 'running')
) STRICT;

CREATE INDEX automations_due ON automations(lifecycle_status, dispatch_status, next_run_at);
CREATE INDEX automation_runs_list ON automation_runs(automation_id, created_at DESC);
CREATE INDEX automation_runs_session ON automation_runs(session_id) WHERE session_id IS NOT NULL;
