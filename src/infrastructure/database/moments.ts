import type { DatabaseSync } from 'node:sqlite';
import type { SyncMomentsStore } from '../../application/ports/moments-store.ts';
import { BLANK_CHARACTER_ID } from '../../shared/contracts/character-library.ts';
import {
  actions,
  defaultMember,
  momentsRequestSchema,
  userId,
  type Actor,
  type CircleAction,
  type Level,
  type MemberPrefs,
  type MomentsCursor,
  type MomentsRequest,
  type MomentsState,
  type Pace,
} from '../../shared/contracts/moments.ts';
import {
  nextMomentDueAt,
  nextMomentWindowAt,
} from '../../application/moments/activity-schedule.ts';
import { createMomentJobs, momentBudget } from './moments-jobs.ts';
import { selectMomentPosts } from './moments-feed.ts';
import {
  enqueuePostReactions,
  enqueueCommentReactions,
  retryReaction,
} from './moments-reactions.ts';
import { createHash } from 'node:crypto';

const pageSize = 20;
export type Transact = <T>(operation: () => T) => T;

function memberPrefs(db: DatabaseSync): Record<string, MemberPrefs> {
  const members: Record<string, MemberPrefs> = Object.create(null);
  for (const row of db
    .prepare(
      'SELECT character_id,joined,action,level FROM moments_members JOIN moments_cadences USING(character_id)',
    )
    .all()) {
    const member = (members[String(row.character_id)] ??= {
      ...defaultMember,
      joined: Boolean(row.joined),
    });
    member[row.action as CircleAction] = row.level as Level;
  }
  return members;
}

function readState(db: DatabaseSync, before?: MomentsCursor): MomentsState {
  const row = db.prepare('SELECT * FROM moments_settings WHERE id=1').get()!;
  const posts = selectMomentPosts(db, {
    limit: pageSize + 1,
    includeNotices: true,
    ...(before ? { before } : {}),
  });
  const next = posts.length > pageSize ? posts[pageSize - 1] : null;
  return {
    revision: Number(row.revision),
    enabled: Boolean(row.enabled),
    characterInteractionEnabled:
      row.character_interaction_enabled === null
        ? null
        : Boolean(row.character_interaction_enabled),
    pace: row.respond_only ? 'respond-only' : (row.pace as Pace),
    members: memberPrefs(db),
    status: row.status as MomentsState['status'],
    posts: posts.slice(0, pageSize),
    nextBefore: next ? { at: next.at, id: next.id } : null,
  };
}

function updateSettings(
  db: DatabaseSync,
  request: Extract<MomentsRequest, { op: 'enable' | 'pace' | 'member' | 'character-interaction' }>,
  now: number,
): boolean {
  const settings = db.prepare('SELECT * FROM moments_settings WHERE id=1').get()!;
  const enabled = Boolean(settings.enabled),
    pace = settings.pace as Pace;
  const respondOnly = Boolean(settings.respond_only);
  const members = memberPrefs(db);
  function schedule(
    id: string,
    action: CircleAction,
    member: MemberPrefs,
    nextPace: Pace,
    on: boolean,
    first: boolean,
  ) {
    const due =
      on && member.joined && action === 'post'
        ? nextMomentDueAt({
            now,
            action,
            pace: nextPace,
            level: member[action],
            first,
            random: Math.random(),
          })
        : null;
    db.prepare(
      'INSERT INTO moments_cadences(character_id,action,level,due_at) VALUES(?,?,?,?) ON CONFLICT(character_id,action) DO UPDATE SET level=excluded.level,due_at=excluded.due_at',
    ).run(id, action, member[action], due);
  }
  if (request.op === 'character-interaction') {
    if (settings.character_interaction_enabled === Number(request.enabled)) return false;
    db.prepare('UPDATE moments_settings SET character_interaction_enabled=? WHERE id=1').run(
      Number(request.enabled),
    );
    if (!request.enabled) {
      db.prepare(
        "UPDATE moments_jobs SET state='skip' WHERE state='claimed' AND trigger_kind='character-post'",
      ).run();
      db.prepare(
        "UPDATE moments_reactions SET state='cancelled' WHERE trigger_kind='character-post' AND state IN ('pending','claimed')",
      ).run();
    }
    return true;
  }
  if (request.op === 'member') {
    const id = request.characterId;
    if (
      id === BLANK_CHARACTER_ID ||
      id === userId ||
      !db.prepare('SELECT 1 FROM character_library WHERE character_id=?').get(id)
    )
      throw new Error('朋友圈角色不存在');
    const old = members[id] ?? defaultMember;
    const member: MemberPrefs = {
      joined: request.change.joined ?? old.joined,
      post: request.change.post ?? old.post,
      comment: request.change.comment ?? old.comment,
      like: request.change.like ?? old.like,
    };
    if (old.joined === member.joined && actions.every((a) => old[a] === member[a])) return false;
    db.prepare(
      'INSERT INTO moments_members VALUES(?,?) ON CONFLICT(character_id) DO UPDATE SET joined=excluded.joined',
    ).run(id, Number(member.joined));
    for (const action of actions) {
      if (members[id] && old.joined === member.joined && old[action] === member[action]) continue;
      if (!member.joined || member[action] === 'off') {
        db.prepare(
          "UPDATE moments_jobs SET state='skip' WHERE state='claimed' AND character_id=? AND action=?",
        ).run(id, action);
        db.prepare(
          "UPDATE moments_reactions SET state='cancelled' WHERE character_id=? AND action=? AND state IN ('pending','claimed','failed','no-model')",
        ).run(id, action);
      }
      schedule(
        id,
        action,
        member,
        pace,
        enabled && !respondOnly,
        !old.joined || old[action] === 'off',
      );
    }
    return true;
  }
  const currentMode = respondOnly ? 'respond-only' : pace;
  if (request.op === 'enable' ? enabled === request.enabled : currentMode === request.pace)
    return false;
  const nextMode = request.op === 'pace' ? request.pace : currentMode;
  const nextRespondOnly = nextMode === 'respond-only';
  const nextPace = nextMode === 'respond-only' ? pace : nextMode;
  const on = request.op === 'enable' ? request.enabled : enabled;
  // A pace adjustment also adjusts the global spacing of an existing cooldown.
  const nextAt =
    request.op === 'enable' || respondOnly !== nextRespondOnly
      ? now
      : Math.max(
          now,
          Number(settings.next_at) -
            (nextMomentWindowAt(0, pace) - nextMomentWindowAt(0, nextPace)),
        );
  db.prepare(
    "UPDATE moments_settings SET enabled=?,pace=?,respond_only=?,next_at=?,status='ready' WHERE id=1",
  ).run(Number(on), nextPace, Number(nextRespondOnly), nextAt);
  if (!on) {
    db.prepare("UPDATE moments_jobs SET state='skip' WHERE state='claimed'").run();
    db.prepare(
      "UPDATE moments_reactions SET state='cancelled' WHERE state IN ('pending','claimed','failed','no-model')",
    ).run();
  } else if (nextRespondOnly) {
    db.prepare(
      "UPDATE moments_jobs SET state='skip' WHERE state='claimed' AND trigger_kind IN ('cadence','character-post')",
    ).run();
    db.prepare(
      "UPDATE moments_reactions SET state='cancelled' WHERE trigger_kind='character-post' AND state IN ('pending','claimed')",
    ).run();
  }
  for (const [id, member] of Object.entries(members)) {
    for (const action of actions)
      schedule(
        id,
        action,
        member,
        nextPace,
        on && !nextRespondOnly,
        request.op === 'enable' || respondOnly,
      );
  }
  return true;
}

function userInteraction(
  db: DatabaseSync,
  request: Extract<MomentsRequest, { op: 'post' | 'comment' | 'like' }>,
  now: number,
): boolean {
  const settings = db.prepare('SELECT enabled FROM moments_settings WHERE id=1').get()!;
  const enabled = Boolean(settings.enabled);
  if (request.op === 'like') {
    if (!enabled) throw new Error('朋友圈已关闭');
    if (!db.prepare('SELECT 1 FROM moments_posts WHERE id=?').get(request.postId))
      throw new Error('动态已不存在');
    const result = request.liked
      ? db
          .prepare(
            'INSERT INTO moments_likes VALUES(?,?,?,?) ON CONFLICT(post_id,author_id) DO NOTHING',
          )
          .run(request.postId, userId, '我', now)
      : db
          .prepare('DELETE FROM moments_likes WHERE post_id=? AND author_id=?')
          .run(request.postId, userId);
    return Number(result.changes) > 0;
  }
  // An empty mentions list uses the same idempotency hash as pre-upgrade comments.
  const hashInput =
    request.op === 'comment' && !request.mentions?.length
      ? { ...request, mentions: undefined }
      : request;
  const hash = createHash('sha256').update(JSON.stringify(hashInput)).digest('hex');
  const prior = db
    .prepare(
      request.op === 'post'
        ? 'SELECT request_hash FROM moments_posts WHERE id=?'
        : 'SELECT request_hash FROM moments_comments WHERE id=?',
    )
    .get(request.id);
  if (prior) {
    if (prior.request_hash !== hash) throw new Error('动态或评论请求标识冲突');
    return false;
  }
  if (!enabled) throw new Error('朋友圈已关闭');
  const mentions: Actor[] = [];
  const lookup = db.prepare(
    "SELECT json_extract(r.summary,'$.name') AS name FROM moments_members m JOIN character_library c USING(character_id) JOIN character_revisions r ON r.character_id=c.character_id AND r.revision=c.latest_revision WHERE m.character_id=? AND m.joined=1",
  );
  for (const id of new Set(request.mentions ?? [])) {
    const card = lookup.get(id);
    if (card && request.text.includes('@' + String(card.name)))
      mentions.push({ id, name: String(card.name) });
  }
  if (request.op === 'post') {
    db.prepare('INSERT INTO moments_posts VALUES(?,?,?,?,?,?,?)').run(
      request.id,
      userId,
      '我',
      request.text,
      now,
      JSON.stringify(mentions),
      hash,
    );
    enqueuePostReactions(db, request.id, mentions, now);
  } else {
    const post = db.prepare('SELECT author_id FROM moments_posts WHERE id=?').get(request.postId);
    if (!post) throw new Error('动态已不存在');
    const parent = request.replyTo
      ? db
          .prepare('SELECT author_id FROM moments_comments WHERE post_id=? AND id=?')
          .get(request.postId, request.replyTo)
      : post;
    if (!parent) throw new Error('回复目标不属于当前动态');
    db.prepare(
      'INSERT INTO moments_comments(id,post_id,author_id,author_name,text,reply_to,created_at,request_hash,mentions) VALUES(?,?,?,?,?,?,?,?,?)',
    ).run(
      request.id,
      request.postId,
      userId,
      '我',
      request.text,
      request.replyTo ?? null,
      now,
      hash,
      JSON.stringify(mentions),
    );
    // Direct replies take precedence. A plain comment on a character post still addresses its author.
    const recipient =
      parent.author_id !== userId && (request.replyTo || !mentions.length)
        ? String(parent.author_id)
        : null;
    enqueueCommentReactions(db, request.postId, request.id, recipient, mentions, now);
  }
  return true;
}

export function createMomentsRepositories(db: DatabaseSync, transact: Transact): SyncMomentsStore {
  return {
    ...createMomentJobs(db, transact),
    momentsRequest(raw) {
      const request = momentsRequestSchema.parse(raw);
      if (request.op === 'read') return readState(db, request.before);
      return transact(() => {
        const now = Date.now();
        const changed =
          request.op === 'enable' ||
          request.op === 'member' ||
          request.op === 'pace' ||
          request.op === 'character-interaction'
            ? updateSettings(db, request, now)
            : request.op === 'retry-reply'
              ? retryReaction(
                  db,
                  request.postId,
                  request.reactionId,
                  now,
                  momentBudget(db, now).user,
                )
              : userInteraction(db, request, now);
        if (changed) db.prepare('UPDATE moments_settings SET revision=revision+1 WHERE id=1').run();
        return readState(db);
      });
    },
  };
}
