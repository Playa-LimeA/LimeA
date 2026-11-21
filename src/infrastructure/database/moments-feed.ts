import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type { Actor, MomentPost, MomentsCursor } from '../../shared/contracts/moments.ts';

export function selectMomentPosts(
  db: DatabaseSync,
  options: { before?: MomentsCursor; id?: string; limit: number },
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
  return posts;
}
