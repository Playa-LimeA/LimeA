ALTER TABLE external_work_runs ADD COLUMN host_id TEXT;
ALTER TABLE external_work_runs ADD COLUMN host_boot_at INTEGER
  CHECK (host_boot_at IS NULL OR (host_id IS NOT NULL AND host_boot_at > 0));
