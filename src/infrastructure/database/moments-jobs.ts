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
import { expireReactionsBefore, isUserReaction, takeReaction } from './moments-reactions.ts';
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

function chooseTarget(
  db: DatabaseSync,
  action: CircleAction,
  actor: string,
): { postId: string; replyTo?: string } | null {
  // First answer the most recent direct reply or comment addressed to this character.
  if (action === 'comment') {
    const directed = db
      .prepare(
        `SELECT c.id,c.post_id FROM (SELECT id,author_id FROM moments_posts ORDER BY created_at DESC,id DESC LIMIT 40) p
      JOIN moments_comments c ON c.post_id=p.id LEFT JOIN moments_comments parent ON parent.id=c.reply_to
      WHERE c.author_id<>? AND (parent.author_id=? OR (c.reply_to IS NULL AND p.author_id=?))
        AND NOT EXISTS(SELECT 1 FROM moments_comments answer WHERE answer.reply_to=c.id AND answer.author_id=?)
        AND c.id NOT IN (SELECT reply_to FROM moments_jobs WHERE character_id=? AND action='comment'
          AND reply_to IS NOT NULL AND state IN ('skip','unknown'))
        AND (c.author_id='$user' OR (SELECT count(*) FROM moments_comments a WHERE a.post_id=p.id AND a.author_id=?)<2)
      ORDER BY (c.author_id='$user') DESC,c.created_at DESC,c.rowid DESC LIMIT 1`,
      )
      .get(actor, actor, actor, actor, actor, actor);
    if (directed) return { postId: String(directed.post_id), replyTo: String(directed.id) };
  }
  // One first-level comment or like per actor per post. Prefer a current mention.
  const eligibility =
    action === 'like'
      ? 'NOT EXISTS(SELECT 1 FROM moments_likes a WHERE a.post_id=p.id AND a.author_id=:actor)'
      : `NOT EXISTS(SELECT 1 FROM moments_comments a WHERE a.post_id=p.id AND a.author_id=:actor AND a.reply_to IS NULL)
         AND (SELECT count(*) FROM moments_comments a WHERE a.post_id=p.id AND a.author_id=:actor)<2`;
  const row = db
    .prepare(
      `SELECT id FROM (SELECT * FROM moments_posts ORDER BY created_at DESC,id DESC LIMIT 40) p
    WHERE p.author_id<>:actor AND p.id NOT IN (SELECT post_id FROM moments_jobs WHERE character_id=:actor
      AND action=:action AND post_id IS NOT NULL AND reply_to IS NULL AND state IN ('skip','unknown')) AND ` +
        eligibility +
        `
    ORDER BY EXISTS(SELECT 1 FROM json_each(p.mentions) WHERE json_extract(value,'$.id')=:actor) DESC,
             p.created_at DESC,p.id DESC LIMIT 1`,
    )
    .get({ actor, action });
  return row ? { postId: String(row.id) } : null;
}

function validClaim(db: DatabaseSync, id: string) {
  const job = db
    .prepare(
      `SELECT j.*,s.respond_only,json_extract(r.summary,'$.name') AS name FROM moments_jobs j
    JOIN moments_settings s ON s.id=1 AND s.enabled=1
    JOIN moments_members m ON m.character_id=j.character_id AND m.joined=1
    JOIN moments_cadences a ON a.character_id=m.character_id AND a.action=j.action AND a.level<>'off'
    JOIN character_library c ON c.character_id=m.character_id AND c.latest_revision=j.card_revision
    JOIN character_revisions r ON r.character_id=c.character_id AND r.revision=c.latest_revision
    WHERE j.id=? AND j.state='claimed'
      AND (j.post_id IS NULL OR EXISTS(SELECT 1 FROM moments_posts WHERE id=j.post_id))
      AND (j.reply_to IS NULL OR EXISTS(SELECT 1 FROM moments_comments WHERE id=j.reply_to AND post_id=j.post_id))`,
    )
    .get(id);
  if (!job) return null;
  const actor = String(job.character_id);
  if (
    job.respond_only &&
    (job.post_id === null ||
      !isUserReaction(
        db,
        actor,
        String(job.action),
        String(job.post_id),
        job.reply_to === null ? null : String(job.reply_to),
      ))
  )
    return null;
  return job.memory_stamp === memoryScope(db, actor).stamp ? job : null;
}

function rebaseOverdue(db: DatabaseSync, now: number, pace: Pace) {
  const overdue = db
    .prepare(
      'SELECT character_id,action,level FROM moments_cadences WHERE due_at<=? ORDER BY due_at,character_id,action',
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
  target: { postId: string; replyTo?: string } | null,
): MomentJob {
  const card = db
    .prepare(
      `SELECT r.runtime,r.revision,json_extract(r.summary,'$.name') AS name,
       json_extract(r.summary,'$.description') AS description FROM character_library c
       JOIN character_revisions r ON r.character_id=c.character_id AND r.revision=c.latest_revision
       WHERE c.character_id=?`,
    )
    .get(actor)!;
  const memory = memoryScope(db, actor);
  const id = randomUUID();
  db.prepare('INSERT INTO moments_jobs VALUES(?,?,?,?,?,?,?,?,?)').run(
    id,
    actor,
    action,
    target?.postId ?? null,
    target?.replyTo ?? null,
    card.revision!,
    memory.stamp,
    'claimed',
    now,
  );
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
    target: target ? selectMomentPosts(db, { id: target.postId, limit: 1 })[0]! : null,
    ...(target?.replyTo ? { replyTo: target.replyTo } : {}),
    contextPosts,
  };
}

export function createMomentJobs(
  db: DatabaseSync,
  transact: Transact,
): Omit<SyncMomentsStore, 'momentsRequest'> {
  let lastPoll: number | undefined;
  return {
    recoverMomentActions({ now }) {
      transact(() => {
        const unknown = db
          .prepare("UPDATE moments_jobs SET state='unknown' WHERE state='claimed'")
          .run().changes;
        if (unknown)
          db.prepare(
            "UPDATE moments_settings SET status='failed',revision=revision+1 WHERE id=1",
          ).run();
        db.prepare('DELETE FROM moments_reactions').run();
        const settings = db
          .prepare('SELECT enabled,respond_only,pace FROM moments_settings WHERE id=1')
          .get()!;
        if (settings.enabled && !settings.respond_only)
          rebaseOverdue(db, now, settings.pace as Pace);
        db.prepare("DELETE FROM moments_jobs WHERE state<>'claimed' AND created_at<?").run(
          now - 30 * 86400_000,
        );
        lastPoll = now;
      });
    },
    claimMomentAction({ now, random = Math.random() }) {
      const settings = db
        .prepare('SELECT enabled,respond_only,pace,next_at FROM moments_settings WHERE id=1')
        .get()!;
      const previous = lastPoll;
      lastPoll = now;
      if (!settings.enabled) return null;
      if (settings.respond_only) {
        if (!db.prepare('SELECT 1 FROM moments_reactions LIMIT 1').get()) return null;
      } else if (
        Number(settings.next_at) > now ||
        !db.prepare('SELECT 1 FROM moments_cadences WHERE due_at<=? LIMIT 1').get(now)
      )
        return null;
      const pace = settings.pace as Pace;
      return transact(() => {
        const resumed = previous !== undefined && now - previous > idleLimit;
        if (resumed) {
          if (settings.respond_only) expireReactionsBefore(db, now - idleLimit);
          else rebaseOverdue(db, now, pace);
        }
        if (db.prepare("SELECT 1 FROM moments_jobs WHERE state='claimed'").get()) return null;
        if (settings.respond_only) {
          const reaction = takeReaction(db);
          return reaction
            ? recordClaim(db, now, reaction.actor, reaction.action, reaction.target)
            : null;
        }
        const due = db
          .prepare(
            `SELECT a.character_id,a.action,a.level FROM moments_cadences a
          JOIN moments_members m USING(character_id)
          WHERE m.joined=1 AND a.due_at<=? AND a.level<>'off'
          ORDER BY a.due_at,a.character_id,a.action`,
          )
          .all(now);
        const update = db.prepare(
          'UPDATE moments_cadences SET due_at=? WHERE character_id=? AND action=?',
        );
        for (const row of due) {
          const actor = String(row.character_id),
            action = row.action as CircleAction;
          const target = action === 'post' ? null : chooseTarget(db, action, actor);
          if (action !== 'post' && !target) {
            update.run(now + 60_000, actor, action);
            continue;
          }
          update.run(
            nextMomentDueAt({ now, action, level: row.level as Level, pace, random }),
            actor,
            action,
          );
          db.prepare('UPDATE moments_settings SET next_at=? WHERE id=1').run(
            nextMomentWindowAt(now, pace),
          );
          return recordClaim(db, now, actor, action, target);
        }
        return null;
      });
    },
    validateMomentAction({ id }) {
      return Boolean(validClaim(db, id));
    },
    settleMomentAction({ id, outcome, text }) {
      transact(() => {
        const job = validClaim(db, id);
        if (!job) {
          // Eligibility may be revoked while a dispatched provider request is still in flight.
          // Keep its eventual uncertainty without changing the current feed or reviving the claim.
          if (outcome === 'unknown') {
            db.prepare(
              "UPDATE moments_jobs SET state='unknown' WHERE id=? AND state IN ('claimed','skip')",
            ).run(id);
          } else {
            db.prepare("UPDATE moments_jobs SET state='skip' WHERE id=? AND state='claimed'").run(
              id,
            );
          }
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
          } else if (job.action === 'comment') {
            db.prepare('INSERT INTO moments_comments VALUES(?,?,?,?,?,?,?,NULL)').run(
              id,
              job.post_id!,
              actor,
              name,
              body!,
              job.reply_to ?? null,
              now,
            );
          } else {
            db.prepare(
              'INSERT INTO moments_likes VALUES(?,?,?,?) ON CONFLICT(post_id,author_id) DO NOTHING',
            ).run(job.post_id!, actor, name, now);
          }
        }
        db.prepare('UPDATE moments_jobs SET state=? WHERE id=?').run(outcome, id);
        const status =
          outcome === 'no-model'
            ? 'no-model'
            : outcome === 'failed' || outcome === 'unknown'
              ? 'failed'
              : 'ready';
        db.prepare(
          'UPDATE moments_settings SET status=?,revision=revision+1 WHERE id=1 AND (status<>? OR ?=1)',
        ).run(status, status, Number(outcome === 'publish'));
      });
    },
  };
}
