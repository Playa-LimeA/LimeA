ALTER TABLE moments_settings ADD COLUMN character_interaction_enabled INTEGER DEFAULT NULL CHECK(character_interaction_enabled IN (0,1));
ALTER TABLE moments_comments ADD COLUMN mentions TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(mentions));
ALTER TABLE moments_jobs ADD COLUMN trigger_kind TEXT NOT NULL DEFAULT 'cadence' CHECK(trigger_kind IN ('cadence','user-post','user-reply','user-mention','character-post'));
ALTER TABLE moments_jobs ADD COLUMN dedup_key TEXT;
ALTER TABLE moments_jobs ADD COLUMN date_key TEXT;
ALTER TABLE moments_jobs ADD COLUMN model_invoked INTEGER NOT NULL DEFAULT 0 CHECK(model_invoked IN (0,1));
CREATE UNIQUE INDEX moments_jobs_dedup ON moments_jobs(dedup_key) WHERE dedup_key IS NOT NULL AND state IN ('claimed','publish','skip','unknown');
CREATE INDEX moments_jobs_daily ON moments_jobs(date_key,trigger_kind) WHERE model_invoked=1;

CREATE TABLE moments_reactions_next (
  id INTEGER PRIMARY KEY,
  character_id TEXT NOT NULL REFERENCES moments_members(character_id) ON DELETE CASCADE,
  action TEXT NOT NULL CHECK(action IN ('comment','like')),
  post_id TEXT NOT NULL REFERENCES moments_posts(id) ON DELETE CASCADE,
  reply_to TEXT REFERENCES moments_comments(id) ON DELETE CASCADE,
  trigger_kind TEXT NOT NULL CHECK(trigger_kind IN ('user-post','user-reply','user-mention','character-post')),
  dedup_key TEXT NOT NULL UNIQUE,
  due_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('pending','claimed','done','failed','no-model','unknown','expired','cancelled')),
  job_id TEXT REFERENCES moments_jobs(id),
  error_code TEXT,
  attempt INTEGER NOT NULL DEFAULT 0 CHECK(attempt>=0),
  CHECK(reply_to IS NULL OR action='comment')
) STRICT;
-- Preserve pending user opportunities and their original 30 minute lifetime.
INSERT OR IGNORE INTO moments_reactions_next(id,character_id,action,post_id,reply_to,trigger_kind,dedup_key,due_at,expires_at,state)
WITH old_reactions AS (
  SELECT r.*,COALESCE(c.created_at,p.created_at) AS triggered_at,
    replace(replace(r.post_id,'%','%25'),':','%3A') AS post_key,
    replace(replace(r.character_id,'%','%25'),':','%3A') AS character_key,
    replace(replace(r.reply_to,'%','%25'),':','%3A') AS reply_key
  FROM moments_reactions r JOIN moments_posts p ON p.id=r.post_id
  LEFT JOIN moments_comments c ON c.id=r.reply_to
)
SELECT id,character_id,action,post_id,reply_to,
  CASE WHEN reply_to IS NULL THEN 'user-post' ELSE 'user-reply' END,
  CASE WHEN reply_to IS NULL THEN 'user-post:'||post_key||':'||character_key||':'||action
       ELSE 'user-comment-reply:'||post_key||':'||reply_key||':'||character_key END,
  triggered_at,triggered_at+1800000,'pending'
FROM old_reactions;
DROP TABLE moments_reactions;
ALTER TABLE moments_reactions_next RENAME TO moments_reactions;
CREATE INDEX moments_reactions_due ON moments_reactions(state,due_at,id);
CREATE INDEX moments_reactions_post ON moments_reactions(post_id,state);
CREATE UNIQUE INDEX moments_reactions_job ON moments_reactions(job_id) WHERE job_id IS NOT NULL;
