import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { MomentJob, SyncMomentsStore } from '../../application/ports/moments-store.ts';
import {
  nextMomentDueAt,
  nextMomentWindowAt,
} from '../../application/moments/activity-schedule.ts';
import type { CharacterRuntime } from '../../shared/contracts/character-library.ts';
import type { CircleAction, Level, Pace } from '../../shared/contracts/moments.ts';
import { readMemoryBucket, readMemorySettings } from './memory-common.ts';
import { selectMomentPosts } from './moments-feed.ts';
import {
  bumpMomentRevision,
  enqueuePostReactions,
  expireReactions,
  reactionAvailable,
  selectReaction,
  type MomentReaction,
  type ReactionTrigger,
} from './moments-reactions.ts';
import type { Transact } from './moments.ts';

const idleLimit = 30 * 60_000;

function memoryScope(db: DatabaseSync, characterId: string) {
  const settings = readMemorySettings(db);
  const row =
    settings.enabled && settings.characterEnabled
      ? db
          .prepare(
            "SELECT bucket_id,version,learning_epoch FROM memory_buckets WHERE kind='character' AND scope_key=? AND enabled=1",
          )
          .get(characterId)
      : undefined;
  return {
    bucketId: row ? String(row.bucket_id) : null,
    stamp: JSON.stringify([
      settings.revision,
      row?.bucket_id ?? null,
      row?.version ?? null,
      row?.learning_epoch ?? null,
    ]),
  };
}

const autonomousLimit = 30;
const userReserve = 10;

function dateKey(now: number) {
  const date = new Date(now);
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map((part) => String(part).padStart(2, '0'))
    .join('-');
}

export function momentBudget(db: DatabaseSync, now: number) {
  const spent = db
    .prepare(
      "SELECT COUNT(*) AS total, SUM(trigger_kind IN ('cadence','character-post')) AS autonomous FROM moments_jobs WHERE date_key=? AND model_invoked=1",
    )
    .get(dateKey(now))!;
  const user = Number(spent.total) < autonomousLimit + userReserve;
  return {
    user,
    autonomous: user && Number(spent.autonomous) < autonomousLimit,
  };
}

function validClaim(db: DatabaseSync, id: string) {
  const job = db
    .prepare(
      `SELECT j.*,s.respond_only,s.pace,s.character_interaction_enabled,rq.id AS reaction_id,rq.state AS reaction_state,json_extract(r.summary,'$.name') AS name FROM moments_jobs j
    JOIN moments_settings s ON s.id=1 AND s.enabled=1
    JOIN moments_members m ON m.character_id=j.character_id AND m.joined=1
    JOIN moments_cadences a ON a.character_id=m.character_id AND a.action=j.action AND a.level<>'off'
    JOIN character_library c ON c.character_id=m.character_id AND c.latest_revision=j.card_revision
    JOIN character_revisions r ON r.character_id=c.character_id AND r.revision=c.latest_revision
    LEFT JOIN moments_reactions rq ON rq.job_id=j.id
    WHERE j.id=? AND j.state='claimed'
      AND (j.post_id IS NULL OR EXISTS(SELECT 1 FROM moments_posts WHERE id=j.post_id))
      AND (j.reply_to IS NULL OR EXISTS(SELECT 1 FROM moments_comments WHERE id=j.reply_to AND post_id=j.post_id))`,
    )
    .get(id);
  if (!job) return null;
  const actor = String(job.character_id);
  if (job.trigger_kind === 'cadence')
    return !job.respond_only && job.memory_stamp === memoryScope(db, actor).stamp ? job : null;
  if (
    job.reaction_state !== 'claimed' ||
    !reactionAvailable(db, {
      id: Number(job.reaction_id),
      actor,
      action: job.action as MomentReaction['action'],
      postId: String(job.post_id),
      replyTo: job.reply_to === null ? null : String(job.reply_to),
      trigger: job.trigger_kind as ReactionTrigger,
      key: String(job.dedup_key),
    })
  )
    return null;
  if (job.trigger_kind === 'character-post') return job;
  return job.memory_stamp === memoryScope(db, actor).stamp ? job : null;
}

function rebaseOverdue(db: DatabaseSync, now: number, pace: Pace) {
  const overdue = db
    .prepare(
      "SELECT character_id,action,level FROM moments_cadences WHERE action='post' AND due_at<=? ORDER BY due_at,character_id",
    )
    .all(now);
  const update = db.prepare(
    'UPDATE moments_cadences SET due_at=? WHERE character_id=? AND action=?',
  );
  for (const [index, row] of overdue.entries()) {
    const due = nextMomentDueAt({
      now,
      action: row.action as CircleAction,
      level: row.level as Level,
      pace,
      random: Math.random(),
      first: index === 0,
    });
    update.run(due, row.character_id!, row.action!);
  }
}

function recordClaim(
  db: DatabaseSync,
  now: number,
  actor: string,
  action: CircleAction,
  reaction: MomentReaction | null,
): MomentJob {
  const card = db
    .prepare(
      `SELECT r.runtime,r.revision,json_extract(r.summary,'$.name') AS name,
       json_extract(r.summary,'$.description') AS description FROM character_library c
       JOIN character_revisions r ON r.character_id=c.character_id AND r.revision=c.latest_revision
       WHERE c.character_id=?`,
    )
    .get(actor)!;
  const pure = reaction?.trigger === 'character-post';
  const memory = pure ? { bucketId: null, stamp: '' } : memoryScope(db, actor);
  const id = randomUUID();
  db.prepare(
    'INSERT INTO moments_jobs(id,character_id,action,post_id,reply_to,card_revision,memory_stamp,state,created_at,trigger_kind,dedup_key) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
  ).run(
    id,
    actor,
    action,
    reaction?.postId ?? null,
    reaction?.replyTo ?? null,
    card.revision!,
    memory.stamp,
    'claimed',
    now,
    reaction?.trigger ?? 'cadence',
    reaction?.key ?? null,
  );
  if (reaction)
    db.prepare(
      "UPDATE moments_reactions SET state='claimed',attempt=attempt+1,job_id=? WHERE id=?",
    ).run(id, reaction.id);
  const contextPosts = db
    .prepare(
      'SELECT author_id,author_name,text FROM moments_posts ORDER BY created_at DESC,id DESC LIMIT 5',
    )
    .all()
    .map((p) => ({
      author: { id: String(p.author_id), name: String(p.author_name) },
      text: String(p.text),
    }));
  return {
    id,
    actor: { id: actor, name: String(card.name) },
    description: String(card.description ?? ''),
    action,
    cardRevision: Number(card.revision),
    runtime: JSON.parse(String(card.runtime)) as CharacterRuntime,
    memories: memory.bucketId
      ? readMemoryBucket(db, memory.bucketId).entries.map((entry) => entry.text)
      : [],
    target: reaction ? selectMomentPosts(db, { id: reaction.postId, limit: 1 })[0]! : null,
    ...(reaction?.replyTo ? { replyTo: reaction.replyTo } : {}),
    contextPosts,
  };
}

/**
 * A claim that never reached the model and is interrupted by shutdown or a refreshed memory
 * snapshot gives its opportunity back. Explicit revocations (left circle, toggle off) are not
 * handled here and fall through to the 'skip' path. The unsent job becomes 'failed', which
 * does not occupy moments_jobs_dedup, so the reaction can be claimed again.
 */
function releaseInterrupted(db: DatabaseSync, id: string, now: number) {
  const job = db
    .prepare("SELECT model_invoked FROM moments_jobs WHERE id=? AND state='claimed'")
    .get(id);
  if (!job) return true;
  if (job.model_invoked) {
    db.prepare("UPDATE moments_jobs SET state='unknown' WHERE id=?").run(id);
    const changed = db
      .prepare("UPDATE moments_reactions SET state='unknown' WHERE job_id=? AND state='claimed'")
      .run(id).changes;
    if (changed) bumpMomentRevision(db);
    return true;
  }
  const row = db
    .prepare("SELECT * FROM moments_reactions WHERE job_id=? AND state='claimed'")
    .get(id);
  if (!row) {
    const cadence = db
      .prepare(
        `SELECT 1 FROM moments_jobs j JOIN moments_settings s ON s.id=1 AND s.enabled=1 AND s.respond_only=0
         JOIN moments_members m ON m.character_id=j.character_id AND m.joined=1
         JOIN moments_cadences a ON a.character_id=m.character_id AND a.action=j.action AND a.level<>'off'
         WHERE j.id=? AND j.trigger_kind='cadence'`,
      )
      .get(id);
    if (!cadence) return false;
    db.prepare("UPDATE moments_jobs SET state='failed' WHERE id=?").run(id);
    return true;
  }
  if (
    !reactionAvailable(db, {
      id: Number(row.id),
      actor: String(row.character_id),
      action: row.action as MomentReaction['action'],
      postId: String(row.post_id),
      replyTo: row.reply_to === null ? null : String(row.reply_to),
      trigger: row.trigger_kind as ReactionTrigger,
      key: String(row.dedup_key),
    })
  )
    return false;
  db.prepare("UPDATE moments_jobs SET state='failed' WHERE id=?").run(id);
  db.prepare(
    `UPDATE moments_reactions SET job_id=NULL,attempt=MAX(attempt-1,0),
     state=CASE WHEN expires_at<=? THEN 'expired' ELSE 'pending' END WHERE id=?`,
  ).run(now, row.id!);
  bumpMomentRevision(db);
  return true;
}

export function createMomentJobs(
  db: DatabaseSync,
  transact: Transact,
): Omit<SyncMomentsStore, 'momentsRequest'> {
  let lastPoll: number | undefined;
  return {
    recoverMomentActions({ now }) {
      transact(() => {
        const autonomous = db
          .prepare(
            "SELECT 1 FROM moments_jobs WHERE state='claimed' AND trigger_kind IN ('cadence','character-post')",
          )
          .get();
        db.prepare("UPDATE moments_jobs SET state='unknown' WHERE state='claimed'").run();
        if (autonomous)
          db.prepare(
            "UPDATE moments_settings SET status='failed',revision=revision+1 WHERE id=1",
          ).run();
        const reactions = db
          .prepare("UPDATE moments_reactions SET state='unknown' WHERE state='claimed'")
          .run().changes;
        const expired = expireReactions(db, now);
        if (reactions || expired) bumpMomentRevision(db);
        const settings = db
          .prepare('SELECT enabled,respond_only,pace FROM moments_settings WHERE id=1')
          .get()!;
        if (settings.enabled && !settings.respond_only)
          rebaseOverdue(db, now, settings.pace as Pace);
        db.prepare(
          "DELETE FROM moments_jobs WHERE state<>'claimed' AND post_id IS NULL AND created_at<?",
        ).run(now - 30 * 86400_000);
        lastPoll = now;
      });
    },
    claimMomentAction({ now, random = Math.random() }) {
      const previous = lastPoll;
      lastPoll = now;
      return transact(() => {
        if (expireReactions(db, now)) bumpMomentRevision(db);
        const settings = db.prepare('SELECT * FROM moments_settings WHERE id=1').get()!;
        if (
          !settings.enabled ||
          db.prepare("SELECT 1 FROM moments_jobs WHERE state='claimed'").get()
        )
          return null;
        const pace = settings.pace as Pace;
        if (!settings.respond_only && previous !== undefined && now - previous > idleLimit)
          rebaseOverdue(db, now, pace);
        const budget = momentBudget(db, now);
        if (budget.user) {
          const reaction = selectReaction(db, now, false);
          if (reaction) return recordClaim(db, now, reaction.actor, reaction.action, reaction);
        } else {
          const capped = db
            .prepare(
              "UPDATE moments_reactions SET state='failed',error_code='daily-cap' WHERE state='pending' AND trigger_kind<>'character-post' AND due_at<=?",
            )
            .run(now).changes;
          if (capped) bumpMomentRevision(db);
        }
        if (settings.respond_only) return null;
        if (!budget.autonomous || Number(settings.next_at) > now) return null;
        const reaction =
          settings.character_interaction_enabled === 1 ? selectReaction(db, now, true) : null;
        const due = reaction
          ? undefined
          : db
              .prepare(
                `SELECT a.character_id,a.level FROM moments_cadences a JOIN moments_members m USING(character_id)
           WHERE m.joined=1 AND a.action='post' AND a.due_at<=? AND a.level<>'off'
           ORDER BY a.due_at,a.character_id LIMIT 1`,
              )
              .get(now);
        if (!reaction && !due) return null;
        db.prepare('UPDATE moments_settings SET next_at=? WHERE id=1').run(
          nextMomentWindowAt(now, pace),
        );
        if (reaction) return recordClaim(db, now, reaction.actor, reaction.action, reaction);
        const actor = String(due!.character_id);
        db.prepare(
          "UPDATE moments_cadences SET due_at=? WHERE character_id=? AND action='post'",
        ).run(
          nextMomentDueAt({ now, action: 'post', level: due!.level as Level, pace, random }),
          actor,
        );
        return recordClaim(db, now, actor, 'post', null);
      });
    },
    validateMomentAction({ id }) {
      return Boolean(validClaim(db, id));
    },
    beginMomentInvocation({ id, now }) {
      return transact(() => {
        const job = validClaim(db, id);
        if (!job || job.model_invoked) return 'stale';
        const budget = momentBudget(db, now);
        const autonomous = job.trigger_kind === 'character-post' || job.trigger_kind === 'cadence';
        if (!(autonomous ? budget.autonomous : budget.user)) return 'daily-cap';
        db.prepare('UPDATE moments_jobs SET model_invoked=1,date_key=? WHERE id=?').run(
          dateKey(now),
          id,
        );
        return 'ready';
      });
    },
    settleMomentAction({ id, outcome: requested, text, errorCode }) {
      transact(() => {
        let outcome: Exclude<typeof requested, 'interrupted' | 'not-sent'>;
        if (requested === 'not-sent') {
          // Admission reserved usage, but the service confirms it never dispatched the request.
          // Also refund a concurrently revoked job without reviving its cancelled reaction.
          db.prepare(
            "UPDATE moments_jobs SET model_invoked=0,date_key=NULL WHERE id=? AND state IN ('claimed','skip')",
          ).run(id);
        }
        if (requested === 'interrupted' || requested === 'not-sent') {
          if (releaseInterrupted(db, id, Date.now())) return;
          outcome = 'skip';
        } else outcome = requested;
        const job = validClaim(db, id);
        if (!job) {
          const terminal = outcome === 'unknown' ? 'unknown' : 'skip';
          db.prepare(
            "UPDATE moments_jobs SET state=? WHERE id=? AND (state='claimed' OR (state='skip' AND ?='unknown'))",
          ).run(terminal, id, terminal);
          const changed = db
            .prepare(
              "UPDATE moments_reactions SET state=? WHERE job_id=? AND (state='claimed' OR (state='cancelled' AND ?='unknown'))",
            )
            .run(outcome === 'unknown' ? 'unknown' : 'cancelled', id, outcome).changes;
          if (changed) bumpMomentRevision(db);
          return;
        }
        const actor = String(job.character_id),
          name = String(job.name),
          now = Date.now();
        if (outcome === 'publish') {
          const body = text?.trim();
          if (
            job.action !== 'like' &&
            (!body || body.length > (job.action === 'post' ? 2000 : 500))
          )
            throw new Error('生成的动态或评论长度不合要求');
          if (job.action === 'post') {
            db.prepare("INSERT INTO moments_posts VALUES(?,?,?,?,?,'[]',NULL)").run(
              id,
              actor,
              name,
              body!,
              now,
            );
            if (job.character_interaction_enabled === 1)
              enqueuePostReactions(db, id, [], now, { author: actor, pace: job.pace as Pace });
          } else if (job.action === 'comment') {
            db.prepare(
              'INSERT INTO moments_comments(id,post_id,author_id,author_name,text,reply_to,created_at,request_hash) VALUES(?,?,?,?,?,?,?,NULL)',
            ).run(id, job.post_id!, actor, name, body!, job.reply_to ?? null, now);
          } else {
            db.prepare(
              'INSERT INTO moments_likes VALUES(?,?,?,?) ON CONFLICT(post_id,author_id) DO NOTHING',
            ).run(job.post_id!, actor, name, now);
          }
        }
        db.prepare('UPDATE moments_jobs SET state=? WHERE id=?').run(outcome, id);
        if (job.reaction_id !== null) {
          const state = outcome === 'publish' || outcome === 'skip' ? 'done' : outcome;
          db.prepare(
            "UPDATE moments_reactions SET state=?,error_code=? WHERE job_id=? AND state='claimed'",
          ).run(state, errorCode ?? null, id);
        }
        if (job.trigger_kind !== 'cadence' && job.trigger_kind !== 'character-post') {
          bumpMomentRevision(db);
          return;
        }
        const status =
          outcome === 'no-model'
            ? 'no-model'
            : outcome === 'failed' || outcome === 'unknown'
              ? 'failed'
              : 'ready';
        db.prepare(
          'UPDATE moments_settings SET status=?,revision=revision+1 WHERE id=1 AND (status<>? OR ?=1)',
        ).run(status, status, Number(outcome === 'publish' || job.reaction_id !== null));
      });
    },
  };
}
