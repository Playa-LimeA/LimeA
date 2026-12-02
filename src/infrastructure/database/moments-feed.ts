import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type {
  Actor,
  MomentPost,
  MomentReplyNotice,
  MomentsCursor,
} from '../../shared/contracts/moments.ts';

export function selectMomentPosts(
  db: DatabaseSync,
  options: { before?: MomentsCursor; id?: string; limit: number; includeNotices?: boolean },
): MomentPost[] {
  let where = '';
  const args: SQLInputValue[] = [];
  if (options.id !== undefined) {
    where = 'WHERE id=?';
    args.push(options.id);
  } else if (options.before) {
    where = 'WHERE (created_at,id)<(?,?)';
    args.push(options.before.at, options.before.id);
  }
  const records = db
    .prepare('SELECT * FROM moments_posts ' + where + ' ORDER BY created_at DESC,id DESC LIMIT ?')
    .all(...args, options.limit);
  const posts: MomentPost[] = records.map((row) => ({
    id: String(row.id),
    author: { id: String(row.author_id), name: String(row.author_name) },
    text: String(row.text),
    at: Number(row.created_at),
    mentions: JSON.parse(String(row.mentions)) as Actor[],
    likes: [],
    replies: [],
  }));
  if (!posts.length) return posts;
  const byId = new Map(posts.map((post) => [post.id, post]));
  const ids = [...byId.keys()];
  const slots = ids.map(() => '?').join(',');
  const likes = db
    .prepare(
      'SELECT post_id,author_id,author_name FROM moments_likes WHERE post_id IN (' +
        slots +
        ') ORDER BY created_at,author_id',
    )
    .all(...ids);
  for (const row of likes) {
    byId
      .get(String(row.post_id))!
      .likes.push({ id: String(row.author_id), name: String(row.author_name) });
  }
  const replies = db
    .prepare(
      'SELECT c.*,p.author_id AS target_id,p.author_name AS target_name FROM moments_comments c ' +
        'LEFT JOIN moments_comments p ON p.id=c.reply_to WHERE c.post_id IN (' +
        slots +
        ') ORDER BY c.created_at,c.rowid',
    )
    .all(...ids);
  for (const row of replies) {
    byId.get(String(row.post_id))!.replies.push({
      id: String(row.id),
      author: { id: String(row.author_id), name: String(row.author_name) },
      text: String(row.text),
      ...(row.reply_to
        ? {
            replyTo: String(row.reply_to),
            target: { id: String(row.target_id), name: String(row.target_name) },
          }
        : {}),
    });
  }
  if (options.includeNotices) {
    const notices = db
      .prepare(
        `SELECT q.id,q.post_id,q.reply_to,q.state,q.error_code,json_extract(r.summary,'$.name') AS name
         FROM moments_reactions q JOIN character_library c ON c.character_id=q.character_id
         JOIN character_revisions r ON r.character_id=c.character_id AND r.revision=c.latest_revision
         WHERE q.post_id IN (${slots}) AND q.trigger_kind<>'character-post'
           AND (q.reply_to IS NOT NULL OR q.trigger_kind='user-mention' OR (q.action='comment'
             AND EXISTS(SELECT 1 FROM moments_posts p, json_each(p.mentions) m
               WHERE p.id=q.post_id AND json_extract(m.value,'$.id')=q.character_id)))
           AND q.state IN ('pending','claimed','failed','no-model','unknown')
         ORDER BY q.post_id,q.id`,
      )
      .all(...ids);
    for (const row of notices) {
      const post = byId.get(String(row.post_id))!;
      const state =
        row.error_code === 'daily-cap'
          ? 'daily-cap'
          : row.state === 'claimed'
            ? 'pending'
            : (row.state as MomentReplyNotice['state']);
      const owner =
        row.reply_to === null ? post : post.replies.find((comment) => comment.id === row.reply_to);
      if (!owner) continue;
      (owner.replyNotices ??= []).push({
        id: Number(row.id),
        name: String(row.name),
        state,
        retryable: row.state === 'failed' || row.state === 'no-model',
      });
    }
  }
  return posts;
}
