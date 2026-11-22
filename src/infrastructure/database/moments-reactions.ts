import type { DatabaseSync } from 'node:sqlite';
import type { Level } from '../../shared/contracts/moments.ts';

const chance = { off: 0, low: 0.2, medium: 0.45, high: 0.8 } as const satisfies Record<
  Level,
  number
>;
const maxResponders = 2;

/** Called in the same transaction as the new user post, after its mentions are verified. */
export function enqueuePostReactions(
  db: DatabaseSync,
  postId: string,
  mentions: readonly { id: string }[],
) {
  const mentioned = new Set(mentions.map(({ id }) => id));
  const members = db
    .prepare(
      `SELECT m.character_id,c.level AS comment,l.level AS like FROM moments_members m
       JOIN moments_cadences c ON c.character_id=m.character_id AND c.action='comment'
       JOIN moments_cadences l ON l.character_id=m.character_id AND l.action='like'
       WHERE m.joined=1 AND (c.level<>'off' OR l.level<>'off')`,
    )
    .all();
  const candidates = members.flatMap((row) => {
    const actor = String(row.character_id);
    const comment = chance[row.comment as Level],
      like = chance[row.like as Level];
    const named = mentioned.has(actor);
    if (!named && Math.random() >= 1 - (1 - comment) * (1 - like)) return [];
    const action = Math.random() * (comment + like) < comment ? 'comment' : 'like';
    return [{ actor, action, named, rank: Math.random() }];
  });
  candidates.sort((a, b) => Number(b.named) - Number(a.named) || a.rank - b.rank);
  const insert = db.prepare(
    'INSERT INTO moments_reactions(character_id,action,post_id) VALUES(?,?,?)',
  );
  for (const { actor, action } of candidates.slice(0, maxResponders))
    insert.run(actor, action, postId);
}

export function enqueueReplyReaction(
  db: DatabaseSync,
  postId: string,
  userCommentId: string,
  addresseeId: string,
) {
  db.prepare(
    `INSERT INTO moments_reactions(character_id,action,post_id,reply_to)
     SELECT m.character_id,'comment',?,? FROM moments_members m JOIN moments_cadences c USING(character_id)
     WHERE m.character_id=? AND m.joined=1 AND c.action='comment' AND c.level<>'off'`,
  ).run(postId, userCommentId, addresseeId);
}

/** A new root reaction belongs on a user post. A directed comment belongs to its actual recipient. */
export function isUserReaction(
  db: DatabaseSync,
  actor: string,
  action: string,
  postId: string,
  replyTo: string | null,
) {
  if (replyTo === null)
    return (
      (action === 'comment' || action === 'like') &&
      !!db.prepare("SELECT 1 FROM moments_posts WHERE id=? AND author_id='$user'").get(postId)
    );
  return (
    action === 'comment' &&
    !!db
      .prepare(
        `SELECT 1 FROM moments_comments c
     JOIN moments_posts p ON p.id=c.post_id LEFT JOIN moments_comments parent ON parent.id=c.reply_to
     WHERE c.id=? AND c.post_id=? AND c.author_id='$user' AND COALESCE(parent.author_id,p.author_id)=?`,
      )
      .get(replyTo, postId, actor)
  );
}

export function expireReactionsBefore(db: DatabaseSync, cutoff: number) {
  db.prepare(
    `DELETE FROM moments_reactions WHERE id IN (
       SELECT r.id FROM moments_reactions r JOIN moments_posts p ON p.id=r.post_id
       LEFT JOIN moments_comments c ON c.id=r.reply_to
       WHERE COALESCE(c.created_at,p.created_at) < ?
     )`,
  ).run(cutoff);
}

/** Consume once, in the transaction that records the model request intent. */
export function takeReaction(db: DatabaseSync) {
  const row = db
    .prepare(
      `DELETE FROM moments_reactions WHERE id=(SELECT id FROM moments_reactions ORDER BY id LIMIT 1)
     RETURNING character_id,action,post_id,reply_to`,
    )
    .get();
  return row
    ? {
        actor: String(row.character_id),
        action: row.action as 'comment' | 'like',
        target: {
          postId: String(row.post_id),
          ...(row.reply_to === null ? {} : { replyTo: String(row.reply_to) }),
        },
      }
    : null;
}
