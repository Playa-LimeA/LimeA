import type { DatabaseSync } from 'node:sqlite';
import type { Actor, Level, Pace } from '../../shared/contracts/moments.ts';

const chance: Record<Level, number> = { off: 0, low: 0.2, medium: 0.45, high: 0.8 };
const delayMinutes = { quiet: [2, 8], regular: [1, 4], lively: [0.5, 2] } as const;
const lifetime = 30 * 60_000;
const maxResponders = 2;
export const characterCommentLimit = 2;
export const characterLikeLimit = 4;

export type ReactionTrigger = 'user-post' | 'user-reply' | 'user-mention' | 'character-post';
export interface MomentReaction {
  id: number;
  actor: string;
  action: 'comment' | 'like';
  postId: string;
  replyTo: string | null;
  trigger: ReactionTrigger;
  key: string;
}

function keyPart(value: string) {
  return value.replaceAll('%', '%25').replaceAll(':', '%3A');
}

function enqueue(db: DatabaseSync, reaction: Omit<MomentReaction, 'id' | 'key'>, dueAt: number) {
  const { actor, action, postId, replyTo, trigger } = reaction;
  const post = keyPart(postId);
  const member = keyPart(actor);
  const key =
    replyTo !== null
      ? `user-comment-reply:${post}:${keyPart(replyTo)}:${member}`
      : trigger === 'user-post'
        ? `user-post:${post}:${member}:${action}`
        : `auto-post-${action}:${post}:${member}`;
  db.prepare(
    `INSERT INTO moments_reactions
     (character_id,action,post_id,reply_to,trigger_kind,dedup_key,due_at,expires_at,state)
     VALUES(?,?,?,?,?,?,?,?,'pending') ON CONFLICT(dedup_key) DO NOTHING`,
  ).run(actor, action, postId, replyTo, trigger, key, dueAt, dueAt + lifetime);
}

/** Only public roster membership is used to weight the draw. */
function relationshipWeight(db: DatabaseSync, author: string, actor: string) {
  const group = db
    .prepare(
      `SELECT g.name FROM team_groups g
     JOIN team_group_members a ON a.room_id=g.room_id AND a.character_id=?
     JOIN team_group_members b ON b.room_id=g.room_id AND b.character_id=?
     ORDER BY g.room_id LIMIT 1`,
    )
    .get(author, actor);
  if (group) return 2;
  const company = db
    .prepare('SELECT COUNT(*) AS members FROM team_company_members WHERE character_id IN (?,?)')
    .get(author, actor);
  return company?.members === 2 ? 1.5 : 1;
}

/** The draw is saved with the post. No later scan picks additional responders. */
export function enqueuePostReactions(
  db: DatabaseSync,
  postId: string,
  mentions: readonly Actor[],
  now: number,
  autonomous?: { author: string; pace: Pace },
) {
  const mentioned = new Set(mentions.map(({ id }) => id));
  const members = db
    .prepare(
      `SELECT m.character_id,c.level AS comment,l.level AS like FROM moments_members m
     JOIN moments_cadences c ON c.character_id=m.character_id AND c.action='comment'
     JOIN moments_cadences l ON l.character_id=m.character_id AND l.action='like'
     WHERE m.joined=1 AND (c.level<>'off' OR l.level<>'off') ORDER BY m.character_id`,
    )
    .all();
  const candidates = members.flatMap((row) => {
    const actor = String(row.character_id);
    if (actor === autonomous?.author) return [];
    const comment = chance[row.comment as Level];
    const like = chance[row.like as Level];
    const named = mentioned.has(actor);
    const weight = 1 - (1 - comment) * (1 - like);
    if (!autonomous && !named && Math.random() >= weight) return [];
    const action = Math.random() * (comment + like) < comment ? 'comment' : 'like';
    const drawWeight = autonomous ? weight * relationshipWeight(db, autonomous.author, actor) : 1;
    return [{ actor, action, named, rank: -Math.log(1 - Math.random()) / drawWeight }] as const;
  });
  candidates.sort((a, b) => Number(b.named) - Number(a.named) || a.rank - b.rank);
  const count = autonomous ? 1 + Number(Math.random() >= 0.5) : maxResponders;
  for (const { actor, action } of candidates.slice(0, count)) {
    const delay = autonomous ? delayMinutes[autonomous.pace] : ([0, 0] as const);
    const dueAt = now + Math.round((delay[0] + Math.random() * (delay[1] - delay[0])) * 60_000);
    enqueue(
      db,
      {
        actor,
        action,
        postId,
        replyTo: null,
        trigger: autonomous ? 'character-post' : 'user-post',
      },
      dueAt,
    );
  }
}

export function enqueueCommentReactions(
  db: DatabaseSync,
  postId: string,
  commentId: string,
  directRecipient: string | null,
  mentions: readonly Actor[],
  now: number,
) {
  const eligible = db.prepare(
    `SELECT 1 FROM moments_members m JOIN moments_cadences c USING(character_id)
     WHERE m.character_id=? AND m.joined=1 AND c.action='comment' AND c.level<>'off'`,
  );
  const targets = new Set(mentions.map(({ id }) => id));
  const candidates = new Set(directRecipient ? [directRecipient, ...targets] : targets);
  let count = 0;
  for (const actor of candidates) {
    if (!eligible.get(actor)) continue;
    enqueue(
      db,
      {
        actor,
        action: 'comment',
        postId,
        replyTo: commentId,
        trigger: actor === directRecipient ? 'user-reply' : 'user-mention',
      },
      now,
    );
    if (++count === maxResponders) break;
  }
}

export function expireReactions(db: DatabaseSync, now: number) {
  return db
    .prepare("UPDATE moments_reactions SET state='expired' WHERE state='pending' AND expires_at<=?")
    .run(now).changes;
}

export function reactionAvailable(db: DatabaseSync, reaction: MomentReaction) {
  const { actor, action, postId, replyTo, trigger, key } = reaction;
  const policy = db
    .prepare(
      `SELECT s.respond_only,s.character_interaction_enabled,p.author_id
     FROM moments_settings s JOIN moments_posts p ON p.id=?
     JOIN moments_members m ON m.character_id=? AND m.joined=1
     JOIN moments_cadences c ON c.character_id=m.character_id AND c.action=? AND c.level<>'off'
     WHERE s.id=1 AND s.enabled=1`,
    )
    .get(postId, actor, action);
  if (!policy) return false;
  if (
    trigger === 'character-post' &&
    (policy.respond_only ||
      policy.character_interaction_enabled !== 1 ||
      policy.author_id === '$user' ||
      policy.author_id === actor)
  )
    return false;
  if (trigger === 'user-post' && policy.author_id !== '$user') return false;
  if (
    replyTo !== null &&
    !db
      .prepare("SELECT 1 FROM moments_comments WHERE id=? AND post_id=? AND author_id='$user'")
      .get(replyTo, postId)
  )
    return false;

  // Also match legacy terminal jobs, which predate explicit dedup keys.
  if (
    db
      .prepare(
        `SELECT 1 FROM moments_jobs WHERE state IN ('publish','skip','unknown')
     AND (dedup_key=? OR (dedup_key IS NULL AND post_id=? AND character_id=? AND action=? AND reply_to IS ?))
     LIMIT 1`,
      )
      .get(key, postId, actor, action, replyTo)
  )
    return false;

  if (action === 'like') {
    if (
      db.prepare('SELECT 1 FROM moments_likes WHERE post_id=? AND author_id=?').get(postId, actor)
    )
      return false;
    return (
      trigger !== 'character-post' ||
      Number(
        db
          .prepare(
            "SELECT COUNT(*) AS total FROM moments_likes WHERE post_id=? AND author_id<>'$user'",
          )
          .get(postId)?.total,
      ) < characterLikeLimit
    );
  }
  if (
    db
      .prepare('SELECT 1 FROM moments_comments WHERE post_id=? AND author_id=? AND reply_to IS ?')
      .get(postId, actor, replyTo)
  )
    return false;
  return (
    trigger !== 'character-post' ||
    Number(
      db
        .prepare(
          "SELECT COUNT(*) AS total FROM moments_comments WHERE post_id=? AND reply_to IS NULL AND author_id<>'$user'",
        )
        .get(postId)?.total,
    ) < characterCommentLimit
  );
}

function asReaction(row: Record<string, unknown>): MomentReaction {
  return {
    id: Number(row.id),
    actor: String(row.character_id),
    action: row.action as MomentReaction['action'],
    postId: String(row.post_id),
    replyTo: row.reply_to === null ? null : String(row.reply_to),
    trigger: row.trigger_kind as ReactionTrigger,
    key: String(row.dedup_key),
  };
}

export function selectReaction(db: DatabaseSync, now: number, autonomous: boolean) {
  const query = db.prepare(
    `SELECT * FROM moments_reactions WHERE state='pending' AND due_at<=?
     AND (trigger_kind='character-post')=? ORDER BY (reply_to IS NOT NULL) DESC,due_at,id LIMIT 1`,
  );
  while (true) {
    const row = query.get(now, Number(autonomous));
    if (!row) return null;
    const reaction = asReaction(row);
    if (reactionAvailable(db, reaction)) return reaction;
    db.prepare("UPDATE moments_reactions SET state='cancelled' WHERE id=?").run(reaction.id);
    bumpMomentRevision(db);
  }
}

export function bumpMomentRevision(db: DatabaseSync) {
  db.prepare('UPDATE moments_settings SET revision=revision+1 WHERE id=1').run();
}

export function retryReaction(
  db: DatabaseSync,
  postId: string,
  id: number,
  now: number,
  canInvoke: boolean,
) {
  const row = db
    .prepare(
      `SELECT * FROM moments_reactions WHERE id=? AND post_id=?
     AND trigger_kind<>'character-post' AND state IN ('failed','no-model')`,
    )
    .get(id, postId);
  if (!row || !reactionAvailable(db, asReaction(row))) throw new Error('这条回应无法重试');
  if (!canInvoke) {
    db.prepare("UPDATE moments_reactions SET state='failed',error_code='daily-cap' WHERE id=?").run(
      id,
    );
  } else {
    db.prepare(
      "UPDATE moments_reactions SET state='pending',due_at=?,expires_at=?,error_code=NULL,job_id=NULL WHERE id=?",
    ).run(now, now + lifetime, id);
  }
  return true;
}
