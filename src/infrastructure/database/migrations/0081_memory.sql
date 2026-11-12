-- 发布后冻结。记忆与主运行共用数据库事务；不回填历史来源。
CREATE TABLE memory_settings (
  id INTEGER PRIMARY KEY CHECK(id=1),
  revision INTEGER NOT NULL DEFAULT 0 CHECK(revision>=0),
  data_revision INTEGER NOT NULL DEFAULT 0 CHECK(data_revision>=0),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
  profile_enabled INTEGER NOT NULL DEFAULT 1 CHECK(profile_enabled IN (0,1)),
  workspace_enabled INTEGER NOT NULL DEFAULT 1 CHECK(workspace_enabled IN (0,1)),
  character_enabled INTEGER NOT NULL DEFAULT 1 CHECK(character_enabled IN (0,1)),
  plugins_enabled INTEGER NOT NULL DEFAULT 0 CHECK(plugins_enabled IN (0,1)),
  model_selection_json TEXT CHECK(model_selection_json IS NULL OR json_valid(model_selection_json)),
  model_fingerprint TEXT,
  rules_version INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL,
  CHECK(enabled=0 OR (model_selection_json IS NOT NULL AND length(model_fingerprint)=64))
) STRICT;
INSERT INTO memory_settings(id,updated_at) VALUES(1,0);
CREATE TABLE memory_buckets (
  bucket_id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK(kind IN ('profile','workspace','character')),
  scope_key TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)),
  learning_epoch INTEGER NOT NULL DEFAULT 0 CHECK(learning_epoch>=0),
  version INTEGER NOT NULL DEFAULT 0 CHECK(version>=0),
  lease_generation INTEGER NOT NULL DEFAULT 0 CHECK(lease_generation>=0),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(kind,scope_key),
  CHECK(kind<>'profile' OR scope_key='global')
) STRICT;
CREATE TABLE memory_run_scopes (
  run_id TEXT NOT NULL,
  bucket_id TEXT NOT NULL REFERENCES memory_buckets(bucket_id),
  learning_epoch INTEGER NOT NULL CHECK(learning_epoch>=0),
  settings_revision INTEGER NOT NULL CHECK(settings_revision>=0),
  rules_version INTEGER NOT NULL,
  admitted_at INTEGER NOT NULL,
  PRIMARY KEY(run_id,bucket_id)
) STRICT;
CREATE TABLE memory_sources (
  source_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  bucket_id TEXT NOT NULL REFERENCES memory_buckets(bucket_id),
  learning_epoch INTEGER NOT NULL CHECK(learning_epoch>=0),
  settings_revision INTEGER NOT NULL CHECK(settings_revision>=0),
  rules_version INTEGER NOT NULL,
  input_message_id TEXT NOT NULL,
  output_message_id TEXT NOT NULL,
  output_revision INTEGER NOT NULL,
  completed_at INTEGER NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('pending','claimed','processed','skipped','failed','unknown')),
  reason TEXT,
  job_id TEXT REFERENCES memory_jobs(job_id) DEFERRABLE INITIALLY DEFERRED,
  locator_json TEXT CHECK(locator_json IS NULL OR json_valid(locator_json)),
  payload_json TEXT CHECK(payload_json IS NULL OR json_valid(payload_json)),
  payload_bytes INTEGER NOT NULL DEFAULT 0 CHECK(payload_bytes BETWEEN 0 AND 16384),
  payload_hash TEXT,
  attempts_spent INTEGER NOT NULL DEFAULT 0 CHECK(attempts_spent BETWEEN 0 AND 3),
  created_at INTEGER NOT NULL,
  UNIQUE(run_id,bucket_id)
) STRICT;
CREATE INDEX memory_sources_pending ON memory_sources(bucket_id,learning_epoch,state,completed_at,source_id);
CREATE TABLE memory_jobs (
  job_id TEXT PRIMARY KEY,
  bucket_id TEXT NOT NULL REFERENCES memory_buckets(bucket_id),
  learning_epoch INTEGER NOT NULL CHECK(learning_epoch>=0),
  settings_revision INTEGER NOT NULL CHECK(settings_revision>=0),
  base_version INTEGER NOT NULL CHECK(base_version>=0),
  lease_generation INTEGER NOT NULL CHECK(lease_generation>=0),
  rules_version INTEGER NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('queued','requesting','result_ready','published','noop','failed','unknown','stale','blocked_connection')),
  source_ids_json TEXT NOT NULL CHECK(json_valid(source_ids_json) AND json_array_length(source_ids_json) BETWEEN 1 AND 4),
  base_revisions_json TEXT NOT NULL CHECK(json_valid(base_revisions_json) AND json_array_length(base_revisions_json)<=32),
  model_selection_json TEXT NOT NULL CHECK(json_valid(model_selection_json)),
  model_fingerprint TEXT NOT NULL,
  request_json TEXT CHECK(request_json IS NULL OR json_valid(request_json)),
  request_hash TEXT,
  result_json TEXT CHECK(result_json IS NULL OR json_valid(result_json)),
  result_hash TEXT,
  result_attempt_id TEXT REFERENCES memory_attempts(attempt_id) DEFERRABLE INITIALLY DEFERRED,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  error_code TEXT,
  UNIQUE(bucket_id,job_id)
) STRICT;
CREATE UNIQUE INDEX memory_jobs_one_active ON memory_jobs(bucket_id) WHERE state IN ('queued','requesting','result_ready','blocked_connection');
CREATE INDEX memory_jobs_queue ON memory_jobs(state,created_at);
CREATE TABLE memory_attempts (
  attempt_id TEXT PRIMARY KEY,
  job_id TEXT REFERENCES memory_jobs(job_id),
  purged INTEGER NOT NULL DEFAULT 0 CHECK(purged IN (0,1)),
  ordinal INTEGER NOT NULL CHECK(ordinal BETWEEN 1 AND 3),
  state TEXT NOT NULL CHECK(state IN ('requesting','succeeded','failed','cancelled','unknown')),
  request_hash TEXT NOT NULL,
  quota_day TEXT NOT NULL,
  reserved_units INTEGER NOT NULL CHECK(reserved_units>=0),
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  usage_json TEXT CHECK(usage_json IS NULL OR json_valid(usage_json)),
  error_code TEXT,
  UNIQUE(job_id,ordinal),
  CHECK((job_id IS NOT NULL AND purged=0) OR (job_id IS NULL AND purged=1))
) STRICT;
CREATE UNIQUE INDEX memory_attempts_one_request ON memory_attempts(state) WHERE state='requesting';
CREATE INDEX memory_attempts_job ON memory_attempts(job_id,state);
CREATE TABLE memory_mutations (
  mutation_id TEXT PRIMARY KEY,
  request_key TEXT NOT NULL UNIQUE,
  request_hash TEXT NOT NULL,
  bucket_id TEXT,
  operation TEXT NOT NULL,
  expected_version INTEGER,
  expected_entry_revision INTEGER,
  resulting_version INTEGER,
  resulting_epoch INTEGER,
  target_entry_id TEXT,
  result_json TEXT NOT NULL CHECK(json_valid(result_json)),
  created_at INTEGER NOT NULL,
  UNIQUE(bucket_id,mutation_id)
) STRICT;
CREATE TABLE memory_entries (
  entry_id TEXT PRIMARY KEY,
  bucket_id TEXT NOT NULL REFERENCES memory_buckets(bucket_id),
  current_revision INTEGER NOT NULL CHECK(current_revision>=1),
  state TEXT NOT NULL CHECK(state IN ('active','deleted')),
  locked INTEGER NOT NULL CHECK(locked IN (0,1)),
  position INTEGER NOT NULL CHECK(position>=0),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(bucket_id,entry_id),
  FOREIGN KEY(bucket_id,entry_id,current_revision) REFERENCES memory_entry_revisions(bucket_id,entry_id,revision) DEFERRABLE INITIALLY DEFERRED
) STRICT;
CREATE TABLE memory_entry_revisions (
  bucket_id TEXT NOT NULL,
  entry_id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK(revision>=1),
  body TEXT,
  body_hash TEXT NOT NULL,
  classification TEXT NOT NULL CHECK(classification IN ('fact','preference','inference')),
  origin_job_id TEXT,
  origin_mutation_id TEXT,
  created_at INTEGER NOT NULL,
  redacted_at INTEGER,
  PRIMARY KEY(entry_id,revision),
  UNIQUE(bucket_id,entry_id,revision),
  FOREIGN KEY(bucket_id,entry_id) REFERENCES memory_entries(bucket_id,entry_id) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY(bucket_id,origin_job_id) REFERENCES memory_jobs(bucket_id,job_id) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY(bucket_id,origin_mutation_id) REFERENCES memory_mutations(bucket_id,mutation_id) DEFERRABLE INITIALLY DEFERRED,
  CHECK((origin_job_id IS NULL)<>(origin_mutation_id IS NULL))
) STRICT;
CREATE INDEX memory_revision_job ON memory_entry_revisions(origin_job_id);
CREATE TABLE memory_quota_days (
  day TEXT PRIMARY KEY,
  reserved_calls INTEGER NOT NULL DEFAULT 0 CHECK(reserved_calls>=0),
  charged_units INTEGER NOT NULL DEFAULT 0 CHECK(charged_units>=0),
  known_tokens INTEGER NOT NULL DEFAULT 0 CHECK(known_tokens>=0),
  unknown_attempts INTEGER NOT NULL DEFAULT 0 CHECK(unknown_attempts>=0),
  updated_at INTEGER NOT NULL
) STRICT;
