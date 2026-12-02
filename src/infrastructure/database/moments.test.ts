import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync, constants } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { openDatabase } from './open-database.ts';
import { BLANK_CHARACTER_ID } from '../../shared/contracts/character-library.ts';
import type { StoredCharacterRevision } from '../../application/ports/character-library-store.ts';
import { generateMoment } from '../../application/moments/moment-generation.ts';
import { createMomentsService } from '../../application/moments/moments-service.ts';
import { createMomentsRepositories } from './moments.ts';

const minute = 60_000;
const migrationsDirectory = resolve('src/infrastructure/database/migrations');

test('comment mentions bypass cooldown in both modes and wake at most two members', async (t) => {
  const f = await fixture(t, ['第三位']);
  const s = f.store;
  using db = new DatabaseSync(f.databasePath);
  s.momentsRequest({ op: 'enable', enabled: true });
  s.momentsRequest({ op: 'post', id: 'thread', text: '公开动态', mentions: [] });
  for (const characterId of ['小雨', '云', '第三位']) {
    s.momentsRequest({ op: 'member', characterId, change: { joined: true, post: 'off' } });
  }
  for (const pace of ['regular', 'respond-only'] as const) {
    s.momentsRequest({ op: 'pace', pace });
    s.momentsRequest({ op: 'post', id: pace + '-older', text: '@云', mentions: ['云'] });
    db.prepare('UPDATE moments_settings SET next_at=?').run(Date.now() + 10 * minute);
    const comment = {
      op: 'comment' as const,
      postId: 'thread',
      id: pace,
      text: '@小雨 @云 @第三位',
      mentions: ['小雨', '云', '第三位'],
    };
    s.momentsRequest(comment);
    for (const actor of ['小雨', '云']) {
      const claim = s.claimMomentAction({ now: Date.now() });
      assert.equal(claim?.actor.id, actor);
      assert.equal(claim.replyTo, pace);
      s.settleMomentAction({ id: claim.id, outcome: 'publish', text: '在这里' });
    }
    while (true) {
      const older = s.claimMomentAction({ now: Date.now() });
      if (!older) break;
      assert.equal(older.target?.id, pace + '-older');
      s.settleMomentAction({ id: older.id, outcome: 'skip' });
    }
  }
});
function card(id: string, revision = 1): StoredCharacterRevision {
  return {
    summary: {
      characterId: id,
      revision,
      name: id,
      description: '人物设定',
      version: '1',
      avatar: null,
      cover: null,
      builtin: false,
    },
    runtime: { soul: '角色设定' + revision, worldbook: [] },
    archive: new Uint8Array(),
  };
}
async function fixture(t: TestContext, extraMembers: string[] = []) {
  const directory = await mkdtemp(join(tmpdir(), 'limea-moments-'));
  const options = { databasePath: join(directory, 'data.sqlite'), migrationsDirectory };
  let database = await openDatabase(options);
  t.after(async () => {
    database.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 });
  });
  database.store.initializeCharacterLibrary(
    [BLANK_CHARACTER_ID, '小雨', '云', ...extraMembers].map((id) => card(id)),
  );
  return {
    databasePath: options.databasePath,
    get store() {
      return database.store;
    },
    async restart() {
      database.close();
      database = await openDatabase(options);
    },
  };
}

test('已发出的请求在关圈后中断，保留未知状态且重启不会重放点赞', async (t) => {
  const f = await fixture(t),
    s = f.store;
  s.momentsRequest({ op: 'enable', enabled: true });
  s.momentsRequest({
    op: 'member',
    characterId: '小雨',
    change: { joined: true, post: 'off', comment: 'off', like: 'high' },
  });
  // Pin the responder draw: a 'high' like level still skips the post 20% of the time.
  const draw = t.mock.method(Math, 'random', () => 0);
  s.momentsRequest({ op: 'post', id: 'target', text: '第一场雪', mentions: [] });
  draw.mock.restore();
  const now = Date.now() + minute;
  const job = s.claimMomentAction({ now })!;
  assert.ok(s.validateMomentAction(job));
  s.momentsRequest({ op: 'enable', enabled: false });
  s.settleMomentAction({ id: job.id, outcome: 'unknown' });
  s.momentsRequest({ op: 'enable', enabled: true });
  s.settleMomentAction({ id: job.id, outcome: 'unknown' });
  s.settleMomentAction({ id: job.id, outcome: 'publish' });
  await f.restart();
  f.store.recoverMomentActions({ now });
  assert.equal(f.store.claimMomentAction({ now: now + minute }), null);
  const after = f.store.momentsRequest({ op: 'read' });
  assert.deepEqual(after.posts[0]!.likes, []);
  assert.equal(after.status, 'ready');
  const inspect = new DatabaseSync(f.databasePath, { readOnly: true });
  try {
    assert.equal(
      inspect.prepare('SELECT state FROM moments_jobs WHERE id=?').get(job.id)?.state,
      'unknown',
    );
  } finally {
    inspect.close();
  }
});

test('默认关闭；真实用户操作支持幂等重试、同帖回复、成员点名、分页及重启', async (t) => {
  const f = await fixture(t),
    s = f.store;
  assert.equal(s.momentsRequest({ op: 'read' }).enabled, false);
  assert.throws(
    () => s.momentsRequest({ op: 'post', id: 'p', text: '草稿', mentions: [] }),
    /关闭/,
  );
  s.momentsRequest({ op: 'enable', enabled: true });
  assert.throws(
    () =>
      s.momentsRequest({ op: 'member', characterId: BLANK_CHARACTER_ID, change: { joined: true } }),
    /角色/,
  );
  s.momentsRequest({ op: 'member', characterId: '小雨', change: { joined: true } });
  const post = {
    op: 'post',
    id: 'p',
    text: '@小雨 @云 早上好！',
    mentions: ['小雨', '云', '小雨'],
  } as const;
  const request = { ...post, mentions: [...post.mentions] };
  const state = s.momentsRequest(request);
  assert.deepEqual(state.posts[0]!.mentions, [{ id: '小雨', name: '小雨' }]);
  assert.equal(s.momentsRequest(request).revision, state.revision);
  assert.throws(() => s.momentsRequest({ ...request, text: '复用了标识' }), /冲突/);
  const like = s.momentsRequest({ op: 'like', postId: 'p', liked: true });
  assert.equal(s.momentsRequest({ op: 'like', postId: 'p', liked: true }).revision, like.revision);
  s.momentsRequest({ op: 'comment', id: 'c', postId: 'p', text: '早' });
  s.momentsRequest({ op: 'comment', id: 'r', postId: 'p', replyTo: 'c', text: '好' });
  for (let i = 0; i < 23; i++)
    s.momentsRequest({ op: 'post', id: 'p' + i, text: '新的动态' + i, mentions: [] });
  assert.throws(
    () => s.momentsRequest({ op: 'comment', id: 'z', postId: 'p1', replyTo: 'c', text: '串帖' }),
    /不属于/,
  );
  await f.restart();
  const first = f.store.momentsRequest({ op: 'read' }),
    second = f.store.momentsRequest({ op: 'read', before: first.nextBefore! });
  assert.equal(first.posts.length, 20);
  assert.equal(second.posts.length, 4);
  assert.equal(new Set([...first.posts, ...second.posts].map((p) => p.id)).size, 24);
  const p = second.posts.find((p) => p.id === 'p')!;
  assert.equal(p.likes.length, 1);
  assert.deepEqual(p.replies[1]!.target, { id: '$user', name: '我' });
});

test('领用只取本人有效记忆，变更或离圈后不发布；重启后结果未知不重放', async (t) => {
  const f = await fixture(t),
    s = f.store;
  s.updateMemorySettings({
    requestKey: 'mem-enable',
    expectedRevision: 0,
    enabled: true,
    profileEnabled: true,
    workspaceEnabled: true,
    characterEnabled: true,
    pluginsEnabled: false,
    modelSelection: { profileId: 'test', offeringId: 'model' },
    fingerprint: 'c'.repeat(64),
  });
  for (const name of ['小雨', '云']) {
    const b = s.ensureMemoryBucket({ kind: 'character', scopeKey: name });
    s.mutateMemory({
      requestKey: 'add' + name,
      bucketId: b.bucketId,
      expectedVersion: b.version,
      op: 'add',
      text: name + '的记忆',
      classification: 'fact',
    });
  }
  const member = {
    op: 'member',
    characterId: '小雨',
    change: { joined: true, post: 'high', like: 'off', comment: 'off' },
  } as const;
  s.momentsRequest(member);
  s.momentsRequest({ op: 'enable', enabled: true });
  const start = Date.now() + minute;
  const job = s.claimMomentAction({ now: start, random: 0.5 })!;
  assert.equal(job.actor.id, '小雨');
  assert.equal(job.runtime.soul, '角色设定1');
  assert.deepEqual(job.memories, ['小雨的记忆']);
  assert.equal(s.validateMomentAction(job), true);
  assert.equal(s.claimMomentAction({ now: start + 5 * minute }), null);
  const own = s.ensureMemoryBucket({ kind: 'character', scopeKey: '小雨' });
  s.mutateMemory({
    requestKey: 'clear',
    bucketId: own.bucketId,
    expectedVersion: own.version,
    op: 'reset',
  });
  assert.equal(s.validateMomentAction(job), false);
  s.settleMomentAction({ id: job.id, outcome: 'publish', text: '不该发表' });
  assert.deepEqual(s.momentsRequest({ op: 'read' }).posts, []);
  s.momentsRequest({ op: 'member', characterId: '小雨', change: { joined: false } });
  s.momentsRequest(member);
  const next = s.claimMomentAction({ now: start + 6 * minute })!;
  s.momentsRequest({ op: 'member', characterId: '小雨', change: { post: 'off' } });
  s.settleMomentAction({ id: next.id, outcome: 'publish', text: '不该发表' });
  s.momentsRequest(member);
  const interrupted = s.claimMomentAction({ now: start + 12 * minute })!;
  await f.restart();
  f.store.recoverMomentActions({ now: start + 13 * minute });
  assert.equal(f.store.validateMomentAction(interrupted), false);
  f.store.settleMomentAction({ id: interrupted.id, outcome: 'publish', text: '不该再次请求' });
  const after = f.store.momentsRequest({ op: 'read' });
  assert.equal(after.status, 'failed');
  assert.equal(after.posts.length, 0);
});

test('角色实际发帖、按点名评论、点赞，关闭单项及全圈间隔生效', async (t) => {
  const { store: s } = await fixture(t);
  s.momentsRequest({ op: 'enable', enabled: true });
  s.momentsRequest({
    op: 'member',
    characterId: '小雨',
    change: { joined: true, post: 'high', like: 'off', comment: 'off' },
  });
  const start = Date.now() + minute;
  const first = s.claimMomentAction({ now: start, random: 0.5 })!;
  assert.deepEqual(first.memories, []);
  assert.equal(first.action, 'post');
  s.settleMomentAction({ id: first.id, outcome: 'publish', text: '第一条' });
  s.settleMomentAction({ id: first.id, outcome: 'publish', text: '重复' });
  s.momentsRequest({
    op: 'member',
    characterId: '云',
    change: { joined: true, post: 'off', comment: 'high', like: 'off' },
  });
  s.momentsRequest({ op: 'post', id: 'user-post', text: '@云 有空吗', mentions: ['云'] });

  const comment = s.claimMomentAction({ now: start + minute })!;
  assert.equal(comment.action, 'comment');
  assert.equal(comment.target?.id, 'user-post');
  s.settleMomentAction({ id: comment.id, outcome: 'publish', text: '我刚好在这' });
  s.momentsRequest({
    op: 'comment',
    id: 'cancelled-reply',
    postId: 'user-post',
    replyTo: comment.id,
    text: '真的吗？',
  });
  s.momentsRequest({ op: 'member', characterId: '云', change: { like: 'high', comment: 'off' } });
  assert.equal(s.claimMomentAction({ now: start + minute }), null);
  s.momentsRequest({ op: 'post', id: 'like-post', text: '@云 看看这条', mentions: ['云'] });
  const like = s.claimMomentAction({ now: start + minute })!;
  assert.equal(like.action, 'like');
  s.settleMomentAction({ id: like.id, outcome: 'publish' });
  s.momentsRequest({ op: 'member', characterId: '云', change: { like: 'off', comment: 'high' } });
  s.momentsRequest({
    op: 'comment',
    id: 'reply',
    postId: 'user-post',
    replyTo: comment.id,
    text: '再问一次',
  });
  const answer = s.claimMomentAction({ now: start + minute })!;
  assert.equal(answer.replyTo, 'reply');
  s.settleMomentAction({ id: answer.id, outcome: 'publish', text: '真的呀' });
  const feed = s.momentsRequest({ op: 'read' }).posts,
    p = feed.find((p) => p.id === 'user-post')!;
  assert.equal(feed.length, 3);
  assert.equal(feed.find((post) => post.id === 'like-post')?.likes[0]?.name, '云');
  assert.equal(p.replies.at(-1)?.target?.id, '$user');
  s.deleteCharacter('云');
  assert.equal(s.momentsRequest({ op: 'read' }).members['云'], undefined);
  assert.equal(
    s.momentsRequest({ op: 'read' }).posts.find((row) => row.id === p.id)?.likes.length,
    p.likes.length,
  );
});

test('可见性关闭再开、退圈再入及动作关闭再开都永久使旧意图过期', async (t) => {
  const { store: s } = await fixture(t);
  s.momentsRequest({ op: 'enable', enabled: true });
  const set = (change: {
    joined?: boolean;
    post?: 'high' | 'off';
    comment?: 'off';
    like?: 'off';
  }) => s.momentsRequest({ op: 'member', characterId: '小雨', change });
  set({ joined: true, post: 'high', comment: 'off', like: 'off' });
  let now = Date.now() + minute;
  for (const cycle of [
    () => {
      s.momentsRequest({ op: 'enable', enabled: false });
      s.momentsRequest({ op: 'enable', enabled: true });
    },
    () => {
      set({ joined: false });
      set({ joined: true });
    },
    () => {
      set({ post: 'off' });
      set({ post: 'high' });
    },
  ]) {
    const job = s.claimMomentAction({ now })!;
    assert.ok(job);
    cycle();
    assert.equal(s.validateMomentAction(job), false);
    s.settleMomentAction({ id: job.id, outcome: 'publish', text: '旧结果' });
    now += 6 * minute;
  }
  assert.equal(s.momentsRequest({ op: 'read' }).posts.length, 0);
});

test('角色新动态只抽样最多两名，一级评论不会唤起其他角色接话', async (t) => {
  const { store: s } = await fixture(t, ['阿青', '小林']);
  t.mock.method(Math, 'random', () => 0.6);
  const start = Date.now();
  t.mock.timers.enable({ apis: ['Date'], now: start });
  s.momentsRequest({ op: 'enable', enabled: true });
  s.momentsRequest({ op: 'character-interaction', enabled: true });
  for (const characterId of ['小雨', '云', '阿青', '小林']) {
    s.momentsRequest({
      op: 'member',
      characterId,
      change: {
        joined: true,
        post: characterId === '小雨' ? 'high' : 'off',
        comment: 'high',
        like: 'off',
      },
    });
  }
  t.mock.timers.tick(minute);
  const claim = () => s.claimMomentAction({ now: Date.now() });
  const post = claim()!;
  s.settleMomentAction({ id: post.id, outcome: 'publish', text: '角色动态' });
  s.momentsRequest({ op: 'member', characterId: '小雨', change: { post: 'off' } });
  assert.equal(claim(), null);
  const actors = new Set<string>();
  for (let i = 0; i < 2; i++) {
    t.mock.timers.tick(5 * minute);
    const job = claim()!;
    assert.equal(job.target?.id, post.id);
    assert.equal(job.replyTo, undefined);
    assert.equal(job.action, 'comment');
    assert.notEqual(job.actor.id, '小雨');
    actors.add(job.actor.id);
    s.settleMomentAction({ id: job.id, outcome: 'publish', text: '角色发言' });
  }
  assert.equal(actors.size, 2);
  t.mock.timers.tick(5 * minute);
  assert.equal(claim(), null);
  const first = s.momentsRequest({ op: 'read' }).posts[0]!.replies[0]!;
  s.momentsRequest({
    op: 'comment',
    id: 'direct',
    postId: post.id,
    text: '@小林 我想接着问',
    replyTo: first.id,
    mentions: ['小林'],
  });
  assert.equal(claim()?.actor.id, first.author.id);
});

test('跳过或结果未知的点赞机会不会反复向模型提交同一条动态', async (t) => {
  const { store: s } = await fixture(t);
  s.momentsRequest({ op: 'enable', enabled: true });
  s.momentsRequest({
    op: 'member',
    characterId: '小雨',
    change: { joined: true, post: 'off', comment: 'off', like: 'high' },
  });
  t.mock.method(Math, 'random', () => 0.1);
  s.momentsRequest({ op: 'post', id: 'mentioned', text: '@小雨 来看看', mentions: ['小雨'] });
  const start = Date.now() + minute;
  const first = s.claimMomentAction({ now: start, random: 0.5 })!;
  assert.equal(first.target?.id, 'mentioned');
  s.settleMomentAction({ id: first.id, outcome: 'skip' });
  s.momentsRequest({ op: 'post', id: 'other', text: '下雨了', mentions: [] });
  const second = s.claimMomentAction({ now: start + 10 * minute, random: 0.5 })!;
  assert.equal(second.target?.id, 'other');
  s.settleMomentAction({ id: second.id, outcome: 'unknown' });
  assert.equal(s.claimMomentAction({ now: start + 20 * minute }), null);
});

test('只回应我终止在途发圈，保留各角色的设置供三个自动档恢复', async (t) => {
  const f = await fixture(t),
    s = f.store;
  s.momentsRequest({ op: 'enable', enabled: true });
  for (const [id, post] of [
    ['小雨', 'high'],
    ['云', 'off'],
  ] as const) {
    s.momentsRequest({
      op: 'member',
      characterId: id,
      change: { joined: true, post, comment: 'off', like: 'off' },
    });
  }
  const history = { op: 'post' as const, id: '历史动态', text: '旧帖', mentions: [] };
  s.momentsRequest(history);
  const now = Date.now() + minute;
  const autonomous = s.claimMomentAction({ now });
  assert.equal(autonomous?.action, 'post');
  assert.equal(s.momentsRequest({ op: 'pace', pace: 'respond-only' }).pace, 'respond-only');
  assert.equal(s.validateMomentAction(autonomous), false);
  s.settleMomentAction({ id: autonomous.id, outcome: 'publish', text: '过期的自主动态' });
  s.momentsRequest({ op: 'member', characterId: '小雨', change: { comment: 'high' } });
  s.momentsRequest(history);
  assert.equal(s.claimMomentAction({ now: now + minute }), null);

  await f.restart();
  const restored = f.store;
  restored.recoverMomentActions({ now });
  assert.equal(restored.momentsRequest({ op: 'read' }).pace, 'respond-only');
  for (const pace of ['quiet', 'regular', 'lively'] as const) {
    const state = restored.momentsRequest({ op: 'pace', pace });
    assert.equal(state.members['小雨']?.post, 'high');
    assert.equal(state.members['云']?.post, 'off');
    assert.equal(state.members['小雨']?.comment, 'high');
    assert.deepEqual(
      state.posts.map((p) => p.id),
      [history.id],
    );
    if (pace !== 'lively') restored.momentsRequest({ op: 'pace', pace: 'respond-only' });
  }
  restored.momentsRequest({ op: 'member', characterId: '小雨', change: { comment: 'off' } });
  const job = restored.claimMomentAction({ now: now + minute });
  assert.equal(job?.action, 'post');
  assert.equal(job.actor.id, '小雨');
});

test('只回应我对每条新帖最多发放两位角色的互动，优先点名且不连锁或重放', async (t) => {
  const { store: s } = await fixture(t, ['阿青', '小林']);
  t.mock.method(Math, 'random', () => 0.1);
  s.momentsRequest({ op: 'enable', enabled: true });
  s.momentsRequest({ op: 'pace', pace: 'respond-only' });
  for (const id of ['小雨', '阿青', '小林', '云']) {
    s.momentsRequest({
      op: 'member',
      characterId: id,
      change: {
        joined: true,
        post: 'high',
        comment: id === '云' ? 'off' : 'high',
        like: id === '云' ? 'high' : 'off',
      },
    });
  }
  const now = Date.now() + minute;
  for (const mentions of [[], ['云']]) {
    const post = {
      op: 'post' as const,
      id: '新帖' + mentions.length,
      text: mentions.length ? '@云 看这里' : '出发了',
      mentions,
    };
    s.momentsRequest(post);
    s.momentsRequest(post);
    const actors = new Set<string>();
    for (let attempt = 0; attempt < 3; attempt++) {
      const job = s.claimMomentAction({ now });
      if (!job) break;
      assert.equal(job.target?.id, post.id);
      assert.equal(job.replyTo, undefined);
      assert.equal(job.action, job.actor.id === '云' ? 'like' : 'comment');
      assert.ok(!actors.has(job.actor.id));
      actors.add(job.actor.id);
      s.settleMomentAction({ id: job.id, outcome: 'publish', text: '出发吧' });
    }
    assert.ok(actors.size > 0 && actors.size <= 2);
    if (mentions.length) assert.ok(actors.has('云'));
    s.momentsRequest({ op: 'read' });
    s.momentsRequest({ op: 'like', postId: post.id, liked: true });
    s.momentsRequest({ op: 'like', postId: post.id, liked: false });
    s.momentsRequest({ op: 'comment', id: '补充' + post.id, postId: post.id, text: '自己的补充' });
    s.momentsRequest(post);
    assert.equal(s.claimMomentAction({ now }), null);
  }
});

test('只回应我按单项活跃度抽取普通帖；唤醒后仍可回应用户刚发的新帖', async (t) => {
  const { store: s } = await fixture(t);
  t.mock.method(Math, 'random', () => 0.6);
  const start = Date.now();
  t.mock.timers.enable({ apis: ['Date'], now: start });
  s.momentsRequest({ op: 'enable', enabled: true });
  s.momentsRequest({ op: 'pace', pace: 'respond-only' });
  const member = { op: 'member' as const, characterId: '小雨' };
  s.momentsRequest({ ...member, change: { joined: true, like: 'off', comment: 'low' } });
  const post = (id: string) =>
    s.momentsRequest({ op: 'post', id, text: '今天的天气', mentions: [] });
  post('低活跃度');
  assert.equal(s.claimMomentAction({ now: start }), null);
  s.momentsRequest({ ...member, change: { comment: 'high' } });
  post('休眠前');
  t.mock.timers.tick(120 * minute);
  post('唤醒后');
  const job = s.claimMomentAction({ now: Date.now() });
  assert.equal(job?.target?.id, '唤醒后');
  assert.equal(job.action, 'comment');
  s.settleMomentAction({ id: job.id, outcome: 'skip' });
  assert.equal(s.claimMomentAction({ now: Date.now() }), null);
});

test('只回应我在旧角色帖上只将用户的话交给对方，关闭评论的角色不会被唤起', async (t) => {
  const { store: s } = await fixture(t);
  s.momentsRequest({ op: 'enable', enabled: true });
  s.momentsRequest({
    op: 'member',
    characterId: '小雨',
    change: { joined: true, post: 'high', comment: 'off', like: 'off' },
  });
  s.momentsRequest({ op: 'character-interaction', enabled: true });
  const now = Date.now() + 6 * minute;
  const old = s.claimMomentAction({ now: now - 5 * minute });
  assert.equal(old?.action, 'post');
  s.momentsRequest({
    op: 'member',
    characterId: '云',
    change: { joined: true, post: 'off', comment: 'high', like: 'off' },
  });
  s.settleMomentAction({ id: old.id, outcome: 'publish', text: '角色原来的动态' });
  const oldComment = s.claimMomentAction({ now });
  assert.equal(oldComment?.actor.id, '云');
  s.settleMomentAction({ id: oldComment.id, outcome: 'publish', text: '另一位角色的评论' });
  t.mock.method(Math, 'random', () => 0.99);
  for (let i = 0; i < 41; i++) {
    s.momentsRequest({ op: 'post', id: '较新' + i, text: '较新的动态', mentions: [] });
  }
  s.momentsRequest({ op: 'pace', pace: 'respond-only' });
  s.momentsRequest({ op: 'member', characterId: '小雨', change: { comment: 'high' } });
  assert.equal(s.claimMomentAction({ now }), null);
  for (const [userCommentId, actor, parent] of [
    ['问帖主', '小雨', undefined],
    ['问评论者', '云', oldComment.id],
  ] as const) {
    const question = {
      op: 'comment' as const,
      id: userCommentId,
      postId: old.id,
      text: '可以讲讲吗？',
      ...(parent && { replyTo: parent }),
    };
    s.momentsRequest(question);
    const answer = s.claimMomentAction({ now });
    assert.equal(answer?.actor.id, actor);
    assert.equal(answer.action, 'comment');
    assert.equal(answer.replyTo, userCommentId);
    assert.equal(answer.target?.id, old.id);
    s.settleMomentAction({ id: answer.id, outcome: 'publish', text: '给用户的回应' });
    s.momentsRequest(question);
    assert.equal(s.claimMomentAction({ now }), null);
  }
  s.momentsRequest({ op: 'member', characterId: '云', change: { comment: 'off', like: 'high' } });
  s.momentsRequest({
    op: 'comment',
    id: '再问云',
    postId: old.id,
    replyTo: oldComment.id,
    text: '再问一次',
  });
  assert.equal(s.claimMomentAction({ now: now + minute }), null);
});

test('退圈及关闭动作取消用户任务，切档及重启保留仍有效的插话', async (t) => {
  const f = await fixture(t);
  const member = { op: 'member' as const, characterId: '小雨' };
  const s = f.store;
  s.momentsRequest({ op: 'enable', enabled: true });
  s.momentsRequest({ op: 'post', id: 'post', text: '公开内容', mentions: [] });
  s.momentsRequest({
    ...member,
    change: { joined: true, post: 'off', comment: 'high', like: 'off' },
  });
  const comment = (id: string) =>
    f.store.momentsRequest({
      op: 'comment',
      postId: 'post',
      id,
      text: '@小雨 好吗',
      mentions: ['小雨'],
    });
  const claim = () => f.store.claimMomentAction({ now: Date.now() });
  for (const change of [{ joined: false }, { comment: 'off' }] as const) {
    comment(JSON.stringify(change));
    const job = claim()!;
    s.momentsRequest({ ...member, change });
    s.momentsRequest({ ...member, change: { joined: true, comment: 'high' } });
    assert.equal(s.validateMomentAction(job), false);
    s.settleMomentAction({ id: job.id, outcome: 'publish', text: '过期回应' });
    assert.equal(claim(), null);
  }
  comment('in-flight');
  comment('pending');
  const first = claim()!;
  assert.equal(s.beginMomentInvocation({ id: first.id, now: Date.now() }), 'ready');
  assert.equal(s.beginMomentInvocation({ id: first.id, now: Date.now() }), 'stale');
  s.momentsRequest({ op: 'pace', pace: 'respond-only' });
  assert.equal(s.validateMomentAction(first), true);
  await f.restart();
  f.store.recoverMomentActions({ now: Date.now() });
  const unknown = f.store
    .momentsRequest({ op: 'read' })
    .posts[0]!.replies.find((comment) => comment.id === 'in-flight')!
    .replyNotices!.find((notice) => notice.state === 'unknown')!;
  assert.equal(unknown.retryable, false);
  assert.throws(() =>
    f.store.momentsRequest({ op: 'retry-reply', postId: 'post', reactionId: unknown.id }),
  );
  const pending = claim()!;
  assert.equal(pending.replyTo, 'pending');
  f.store.settleMomentAction({ id: pending.id, outcome: 'skip' });
  f.store.settleMomentAction({ id: first.id, outcome: 'publish', text: '过期回应' });
  assert.equal(f.store.momentsRequest({ op: 'read' }).posts[0]?.replies.length, 4);
  comment('expired');
  f.store.recoverMomentActions({ now: Date.now() + 31 * minute });
  using db = new DatabaseSync(f.databasePath, { readOnly: true });
  assert.equal(
    db.prepare("SELECT state FROM moments_reactions WHERE reply_to='expired'").get()?.state,
    'expired',
  );
});

test('failed and no-model replies may retry the same key; unknown stays terminal across restart', async (t) => {
  const f = await fixture(t);
  const s = f.store;
  s.momentsRequest({ op: 'enable', enabled: true });
  s.momentsRequest({ op: 'post', id: 'thread', text: '话题', mentions: [] });
  s.momentsRequest({ op: 'member', characterId: '云', change: { joined: true, post: 'off' } });
  const comment = {
    op: 'comment' as const,
    postId: 'thread',
    id: 'question',
    text: '@云 问题',
    mentions: ['云'],
  };
  s.momentsRequest(comment);
  const claim = () => f.store.claimMomentAction({ now: Date.now() });
  const notice = () =>
    f.store
      .momentsRequest({ op: 'read' })
      .posts[0]!.replies.find((comment) => comment.id === 'question')!.replyNotices![0]!;
  const first = claim()!;
  const retry = () =>
    f.store.momentsRequest({ op: 'retry-reply', postId: 'thread', reactionId: notice().id });
  let job = first;
  for (const outcome of ['failed', 'no-model'] as const) {
    s.settleMomentAction({ id: job.id, outcome });
    assert.equal(notice().retryable, true);
    assert.equal(notice().state, outcome);
    assert.equal(claim(), null);
    retry();
    job = claim()!;
    assert.notEqual(job.id, first.id);
    assert.equal(job.replyTo, 'question');
  }
  assert.equal(s.beginMomentInvocation({ id: job.id, now: Date.now() }), 'ready');
  s.settleMomentAction({ id: job.id, outcome: 'unknown' });
  await f.restart();
  f.store.recoverMomentActions({ now: Date.now() });
  assert.equal(notice().retryable, false);
  assert.throws(retry);
  f.store.momentsRequest(comment);
  assert.equal(claim(), null);
  using db = new DatabaseSync(f.databasePath, { readOnly: true });
  const keys = db.prepare('SELECT dedup_key FROM moments_jobs').all();
  assert.equal(keys.length, 3);
  assert.ok(keys.every((row) => row.dedup_key === 'user-comment-reply:thread:question:云'));
});

test('the 30 autonomous calls leave 10 user calls and the local day resets the budget', async (t) => {
  const f = await fixture(t);
  const s = f.store;
  const now = new Date(2026, 8, 15, 23, 45).getTime();
  t.mock.timers.enable({ apis: ['Date'], now });
  using db = new DatabaseSync(f.databasePath);
  s.momentsRequest({ op: 'enable', enabled: true });
  s.momentsRequest({ op: 'post', id: 'thread', text: '话题', mentions: [] });
  s.momentsRequest({ op: 'member', characterId: '云', change: { joined: true, post: 'high' } });
  const makePostDue = () =>
    db.exec(
      "UPDATE moments_cadences SET due_at=0 WHERE action='post'; UPDATE moments_settings SET next_at=0",
    );
  const claim = () => f.store.claimMomentAction({ now: Date.now() });
  const invoke = (job: NonNullable<ReturnType<typeof claim>>) =>
    f.store.beginMomentInvocation({ id: job.id, now: Date.now() });
  for (let i = 0; i < 30; i++) {
    makePostDue();
    const job = claim()!;
    assert.equal(job.action, 'post');
    assert.equal(invoke(job), 'ready');
    if (i === 29) {
      await f.restart();
      f.store.recoverMomentActions({ now });
    } else f.store.settleMomentAction({ id: job.id, outcome: 'skip' });
  }
  makePostDue();
  assert.equal(claim(), null);
  for (let i = 0; i <= 10; i++) {
    f.store.momentsRequest({
      op: 'comment',
      postId: 'thread',
      id: 'q' + i,
      text: '@云',
      mentions: ['云'],
    });
    const job = claim();
    if (i === 10) {
      assert.equal(job, null);
    } else {
      assert.equal(job?.replyTo, 'q' + i);
      assert.equal(invoke(job), 'ready');
      f.store.settleMomentAction({ id: job.id, outcome: 'skip' });
    }
  }
  const capped = f.store
    .momentsRequest({ op: 'read' })
    .posts[0]!.replies.find((comment) => comment.id === 'q10')!.replyNotices![0]!;
  assert.equal(capped.state, 'daily-cap');
  assert.equal(
    db
      .prepare(
        "SELECT COUNT(*) AS total FROM moments_jobs WHERE model_invoked=1 AND date_key='2026-09-15'",
      )
      .get()?.total,
    40,
  );
  t.mock.timers.tick(16 * minute);
  f.store.momentsRequest({ op: 'retry-reply', postId: 'thread', reactionId: capped.id });
  const next = claim()!;
  assert.equal(next.replyTo, 'q10');
  assert.equal(invoke(next), 'ready');
  assert.equal(
    db.prepare('SELECT date_key FROM moments_jobs WHERE id=?').get(next.id)?.date_key,
    '2026-09-16',
  );
});

test('an unset or disabled switch prevents role reactions, and turning it off revokes in-flight work', async (t) => {
  const { store: s } = await fixture(t);
  t.mock.method(Math, 'random', () => 0.1);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  s.momentsRequest({ op: 'enable', enabled: true });
  s.momentsRequest({ op: 'member', characterId: '云', change: { joined: true, post: 'off' } });
  const post = (level: 'high' | 'off') =>
    s.momentsRequest({
      op: 'member',
      characterId: '小雨',
      change: { joined: true, post: level, comment: 'off', like: 'off' },
    });
  const claim = () => s.claimMomentAction({ now: Date.now() });
  for (const enabled of [null, false, true]) {
    if (enabled !== null) s.momentsRequest({ op: 'character-interaction', enabled });
    assert.equal(s.momentsRequest({ op: 'read' }).characterInteractionEnabled, enabled);
    post('high');
    t.mock.timers.tick(minute);
    const job = claim()!;
    assert.equal(job.action, 'post');
    s.settleMomentAction({ id: job.id, outcome: 'publish', text: '角色动态' });
    post('off');
    t.mock.timers.tick(5 * minute);
    const reaction = claim();
    if (!enabled) assert.equal(reaction, null);
    else {
      assert.equal(reaction?.target?.id, job.id);
      s.momentsRequest({ op: 'character-interaction', enabled: false });
      s.momentsRequest({ op: 'character-interaction', enabled: true });
      assert.equal(s.validateMomentAction(reaction), false);
      s.settleMomentAction({ id: reaction.id, outcome: 'publish', text: '不应出现' });
    }
  }
  assert.ok(
    s
      .momentsRequest({ op: 'read' })
      .posts.every((post) => !post.replies.length && !post.likes.length),
  );
});

test('role reactions respect existing per-post totals and per-role limits even from the queue', async (t) => {
  const f = await fixture(t, ['c1', 'c2', 'c3', 'c4']);
  const s = f.store;
  const now = Date.now();
  s.momentsRequest({ op: 'enable', enabled: true });
  s.momentsRequest({ op: 'character-interaction', enabled: true });
  for (const characterId of ['云', 'c1']) {
    s.momentsRequest({ op: 'member', characterId, change: { joined: true, post: 'off' } });
  }
  using db = new DatabaseSync(f.databasePath);
  for (const action of ['like', 'comment'] as const) {
    for (const variant of ['total', 'duplicate']) {
      const id = action + variant;
      db.prepare("INSERT INTO moments_posts VALUES(?,'小雨','小雨','旧动态',?,'[]',NULL)").run(
        id,
        now,
      );
      const count = variant === 'duplicate' ? 1 : action === 'like' ? 4 : 2;
      for (let i = 1; i <= count; i++) {
        if (action === 'like')
          db.prepare('INSERT INTO moments_likes VALUES(?,?,?,?)').run(id, 'c' + i, '角色', now);
        else
          db.prepare(
            "INSERT INTO moments_comments(id,post_id,author_id,author_name,text,created_at) VALUES(?,?,?,'角色','旧评论',?)",
          ).run(id + i, id, 'c' + i, now);
      }
      const actor = variant === 'total' ? '云' : 'c1';
      db.prepare(
        `INSERT INTO moments_reactions(character_id,action,post_id,trigger_kind,dedup_key,due_at,expires_at,state)
       VALUES(?,?,?,'character-post',?,?,?,'pending')`,
      ).run(actor, action, id, `auto-post-${action}:${id}:${actor}`, now, now + minute);
    }
  }
  assert.equal(s.claimMomentAction({ now }), null);
  assert.equal(
    db.prepare("SELECT COUNT(*) AS total FROM moments_reactions WHERE state='cancelled'").get()
      ?.total,
    4,
  );
});

test('pure role prompts read neither private conversation tables nor the actor memory bucket', async (t) => {
  const f = await fixture(t);
  using db = new DatabaseSync(f.databasePath);
  const s = f.store;
  db.exec(
    "INSERT INTO sessions(session_id,title,created_at,updated_at) VALUES('private','private-title',1,1)",
  );
  s.beginRun({
    sessionId: 'private',
    runId: 'private-run',
    requestKey: 'private-key',
    inputMessageId: 'private-input',
    outputMessageId: 'private-output',
    content: 'PRIVATE_CHAT_SENTINEL',
  });
  s.updateMemorySettings({
    requestKey: 'private-memory-enable',
    expectedRevision: 0,
    enabled: true,
    profileEnabled: true,
    workspaceEnabled: true,
    characterEnabled: true,
    pluginsEnabled: false,
    modelSelection: { profileId: 'test', offeringId: 'model' },
    fingerprint: 'c'.repeat(64),
  });
  const bucket = s.ensureMemoryBucket({ kind: 'character', scopeKey: '云' });
  s.mutateMemory({
    requestKey: 'private-memory-entry',
    bucketId: bucket.bucketId,
    expectedVersion: bucket.version,
    op: 'add',
    text: 'PRIVATE_MEMORY_SENTINEL',
    classification: 'fact',
  });
  const now = Date.now();
  const blocked =
    /^(sessions|messages|message_parts|conversation_characters|run_characters|context_archive_.*|team_letters|team_group_messages|memory_buckets)$/;
  s.momentsRequest({ op: 'enable', enabled: true });
  s.momentsRequest({ op: 'character-interaction', enabled: true });
  s.momentsRequest({
    op: 'member',
    characterId: '云',
    change: { joined: true, post: 'off', comment: 'high' },
  });
  db.exec("INSERT INTO team_company_members VALUES('小雨'),('云')");
  db.prepare(
    "INSERT INTO moments_posts VALUES('public','小雨','小雨','PUBLIC_POST',?,'[]',NULL)",
  ).run(now);
  db.prepare(
    `INSERT INTO moments_reactions(character_id,action,post_id,trigger_kind,dedup_key,due_at,expires_at,state)
    VALUES('云','comment','public','character-post','auto-post-comment:public:云',?,?,'pending')`,
  ).run(now, now + minute);
  // Enabling stamps next_at with a later clock reading than `now`; open the window explicitly.
  db.exec('UPDATE moments_settings SET next_at=0 WHERE id=1');
  db.setAuthorizer((action, table) =>
    action === constants.SQLITE_READ && table && blocked.test(table)
      ? constants.SQLITE_DENY
      : constants.SQLITE_OK,
  );
  const store = createMomentsRepositories(db, (operation) => {
    db.exec('BEGIN');
    try {
      const result = operation();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  });
  const claim = store.claimMomentAction({ now })!;
  assert.deepEqual(claim.memories, []);
  let prompt = '';
  const result = await generateMoment({
    source: claim,
    signal: new AbortController().signal,
    beforeSend: async () => {
      assert.equal(store.beginMomentInvocation({ id: claim.id, now }), 'ready');
    },
    model: {
      async *stream(input) {
        prompt = String(input.messages[0]?.content);
        yield { type: 'text-delta', delta: '{"publish":true,"text":"公开回应"}' };
        yield { type: 'finish', finishReason: 'stop' };
      },
    },
  });
  assert.equal(result.outcome, 'publish');
  assert.match(prompt, /PUBLIC_POST/);
  assert.doesNotMatch(prompt, /同在当前团队/);
  assert.doesNotMatch(prompt, /PRIVATE_CHAT_SENTINEL|PRIVATE_MEMORY_SENTINEL/);
});

async function interjectionFixture(t: TestContext) {
  const f = await fixture(t);
  f.store.momentsRequest({ op: 'enable', enabled: true });
  f.store.momentsRequest({ op: 'post', id: 'thread', text: '话题', mentions: [] });
  f.store.momentsRequest({
    op: 'member',
    characterId: '云',
    change: { joined: true, post: 'off' },
  });
  f.store.momentsRequest({
    op: 'comment',
    postId: 'thread',
    id: 'question',
    text: '@云 问题',
    mentions: ['云'],
  });
  const store = {
    momentsRequest: async (request: Parameters<typeof f.store.momentsRequest>[0]) =>
      f.store.momentsRequest(request),
    claimMomentAction: async (input: { now: number }) => f.store.claimMomentAction(input),
    validateMomentAction: async (input: { id: string }) => f.store.validateMomentAction(input),
    beginMomentInvocation: async (input: { id: string; now: number }) =>
      f.store.beginMomentInvocation(input),
    settleMomentAction: async (input: Parameters<typeof f.store.settleMomentAction>[0]) =>
      f.store.settleMomentAction(input),
    recoverMomentActions: async (input: { now: number }) => f.store.recoverMomentActions(input),
  };
  const rows = () => {
    using db = new DatabaseSync(f.databasePath, { readOnly: true });
    return {
      jobs: db
        .prepare('SELECT state,model_invoked FROM moments_jobs')
        .all()
        .map((row) => ({ ...row })),
      reaction: {
        ...db
          .prepare('SELECT state,job_id FROM moments_reactions WHERE reply_to IS NOT NULL')
          .get()!,
      },
    };
  };
  return { f, store, rows };
}

test('normal shutdown before the model is called returns the @ interjection to pending and restart retries it', async (t) => {
  const { f, store, rows } = await interjectionFixture(t);
  const gate = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();
  let sends = 0;
  const service = createMomentsService({
    store,
    currentModel: async () => {
      entered.resolve();
      await gate.promise;
      return {
        model: {
          async *stream() {
            sends++;
            yield { type: 'finish', finishReason: 'stop' };
          },
        },
        replyLanguage: 'auto',
        nickname: '小林',
      };
    },
  });
  await service.start();
  await entered.promise;
  const closing = service.dispose();
  gate.resolve();
  await closing;
  assert.equal(sends, 0);
  const after = rows();
  assert.deepEqual(after.reaction, { state: 'pending', job_id: null });
  assert.deepEqual(after.jobs, [{ state: 'failed', model_invoked: 0 }]);
  const notice = f.store.momentsRequest({ op: 'read' }).posts[0]!.replies[0]!.replyNotices![0]!;
  assert.equal(notice.state, 'pending');
  await f.restart();
  f.store.recoverMomentActions({ now: Date.now() });
  const retry = f.store.claimMomentAction({ now: Date.now() });
  assert.equal(retry?.replyTo, 'question');
  assert.equal(f.store.beginMomentInvocation({ id: retry!.id, now: Date.now() }), 'ready');
  f.store.settleMomentAction({ id: retry!.id, outcome: 'publish', text: '收到' });
  assert.equal(rows().reaction.state, 'done');
});

test('a memory snapshot refreshed between claim and send retries the interjection instead of skipping it', async (t) => {
  const { f, store, rows } = await interjectionFixture(t);
  let sends = 0;
  const service = createMomentsService({
    store,
    currentModel: async () => {
      using db = new DatabaseSync(f.databasePath);
      db.prepare(
        "UPDATE moments_jobs SET memory_stamp='refreshed-after-claim' WHERE state='claimed'",
      ).run();
      return {
        model: {
          async *stream() {
            sends++;
            yield { type: 'finish', finishReason: 'stop' };
          },
        },
        replyLanguage: 'auto',
        nickname: '小林',
      };
    },
  });
  try {
    await service.start();
    await service.run();
    assert.equal(sends, 0);
    assert.deepEqual(rows().reaction, { state: 'pending', job_id: null });
    assert.deepEqual(rows().jobs, [{ state: 'failed', model_invoked: 0 }]);
    const retry = f.store.claimMomentAction({ now: Date.now() });
    assert.equal(retry?.replyTo, 'question');
    assert.equal(f.store.beginMomentInvocation({ id: retry!.id, now: Date.now() }), 'ready');
  } finally {
    await service.dispose();
  }
});

test('shutdown after the model was called records unknown and never retries', async (t) => {
  const { f, store, rows } = await interjectionFixture(t);
  const entered = Promise.withResolvers<void>();
  const service = createMomentsService({
    store,
    currentModel: async () => ({
      model: {
        async *stream({ signal }) {
          entered.resolve();
          await new Promise<void>((resolve) =>
            signal.addEventListener('abort', () => resolve(), { once: true }),
          );
          yield { type: 'aborted', reason: 'cancelled' };
        },
      },
      replyLanguage: 'auto',
      nickname: '小林',
    }),
  });
  await service.start();
  await entered.promise;
  await service.dispose();
  assert.deepEqual(rows().reaction, { state: 'unknown', job_id: rows().reaction.job_id });
  assert.deepEqual(rows().jobs, [{ state: 'unknown', model_invoked: 1 }]);
  await f.restart();
  f.store.recoverMomentActions({ now: Date.now() });
  assert.equal(f.store.claimMomentAction({ now: Date.now() }), null);
});

test('shutdown while admission returns refunds the unsent invocation and restart reclaims its reply', async (t) => {
  const { f, store, rows } = await interjectionFixture(t);
  const admitted = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let sends = 0;
  const service = createMomentsService({
    store: {
      ...store,
      async beginMomentInvocation(input) {
        const result = await store.beginMomentInvocation(input);
        admitted.resolve();
        await release.promise;
        return result;
      },
    },
    currentModel: async () => ({
      model: {
        async *stream() {
          sends++;
          yield { type: 'finish', finishReason: 'stop' };
        },
      },
      replyLanguage: 'auto',
      nickname: '小林',
    }),
  });
  try {
    await service.start();
    await admitted.promise;
    assert.equal(rows().jobs[0]?.model_invoked, 1);
    const closing = service.dispose();
    release.resolve();
    await closing;
    assert.equal(sends, 0);
    assert.deepEqual(rows().jobs, [{ state: 'failed', model_invoked: 0 }]);
    assert.deepEqual(rows().reaction, { state: 'pending', job_id: null });
    using db = new DatabaseSync(f.databasePath, { readOnly: true });
    assert.equal(
      db.prepare('SELECT COUNT(*) AS total FROM moments_jobs WHERE date_key IS NOT NULL').get()
        ?.total,
      0,
    );
    await f.restart();
    f.store.recoverMomentActions({ now: Date.now() });
    const retry = f.store.claimMomentAction({ now: Date.now() });
    assert.equal(retry?.replyTo, 'question');
    assert.equal(f.store.beginMomentInvocation({ id: retry!.id, now: Date.now() }), 'ready');
  } finally {
    release.resolve();
    await service.dispose();
  }
});

test('newer unknown replies do not hide an older retryable reply on its original comment', async (t) => {
  const { f } = await interjectionFixture(t);
  const s = f.store;
  const first = s.claimMomentAction({ now: Date.now() })!;
  s.settleMomentAction({ id: first.id, outcome: 'no-model' });
  for (const id of ['newer-one', 'newer-two']) {
    s.momentsRequest({ op: 'comment', id, postId: 'thread', text: '@云 新问题', mentions: ['云'] });
    const job = s.claimMomentAction({ now: Date.now() })!;
    assert.equal(s.beginMomentInvocation({ id: job.id, now: Date.now() }), 'ready');
    s.settleMomentAction({ id: job.id, outcome: 'unknown' });
  }
  const post = s.momentsRequest({ op: 'read' }).posts[0]!;
  assert.deepEqual(
    post.replies.map((comment) => ({
      id: comment.id,
      notices: comment.replyNotices?.map(({ state, retryable }) => ({ state, retryable })),
    })),
    [
      { id: 'question', notices: [{ state: 'no-model', retryable: true }] },
      { id: 'newer-one', notices: [{ state: 'unknown', retryable: false }] },
      { id: 'newer-two', notices: [{ state: 'unknown', retryable: false }] },
    ],
  );
  assert.equal(post.replyNotices?.length ?? 0, 0);
  s.momentsRequest({
    op: 'retry-reply',
    postId: 'thread',
    reactionId: post.replies[0]!.replyNotices![0]!.id,
  });
  assert.equal(s.claimMomentAction({ now: Date.now() })?.replyTo, 'question');
});

test('refunding an unsent admission preserves expiry and explicit revocation', async (t) => {
  for (const revoked of [false, true]) {
    const { f, rows } = await interjectionFixture(t);
    const s = f.store;
    const job = s.claimMomentAction({ now: Date.now() })!;
    assert.equal(s.beginMomentInvocation({ id: job.id, now: Date.now() }), 'ready');
    if (revoked) s.momentsRequest({ op: 'enable', enabled: false });
    else {
      using db = new DatabaseSync(f.databasePath);
      db.prepare("UPDATE moments_reactions SET expires_at=0 WHERE reply_to='question'").run();
    }
    s.settleMomentAction({ id: job.id, outcome: 'not-sent' });
    s.settleMomentAction({ id: job.id, outcome: 'not-sent' });
    assert.equal(rows().jobs[0]?.model_invoked, 0);
    assert.equal(rows().reaction.state, revoked ? 'cancelled' : 'expired');
    await f.restart();
    f.store.recoverMomentActions({ now: Date.now() });
    assert.equal(f.store.claimMomentAction({ now: Date.now() }), null);
  }
});

test('character-interaction off and respond-only also end in-flight character-post jobs', async (t) => {
  for (const change of [
    { op: 'character-interaction', enabled: false },
    { op: 'pace', pace: 'respond-only' },
  ] as const) {
    const f = await fixture(t);
    const s = f.store;
    s.momentsRequest({ op: 'enable', enabled: true });
    s.momentsRequest({ op: 'character-interaction', enabled: true });
    s.momentsRequest({ op: 'member', characterId: '云', change: { joined: true, post: 'off' } });
    s.momentsRequest({ op: 'member', characterId: '小雨', change: { joined: true, post: 'off' } });
    using db = new DatabaseSync(f.databasePath);
    db.prepare(
      "INSERT INTO moments_posts VALUES('autopost','小雨','小雨','自发动态',?,'[]',NULL)",
    ).run(Date.now());
    db.prepare(
      `INSERT INTO moments_reactions(character_id,action,post_id,reply_to,trigger_kind,dedup_key,due_at,expires_at,state)
       VALUES('云','like','autopost',NULL,'character-post','auto-post-like:autopost:云',0,?,'pending')`,
    ).run(Date.now() + 30 * minute);
    const claim = s.claimMomentAction({ now: Date.now() });
    assert.equal(claim?.target?.id, 'autopost');
    s.momentsRequest(change);
    assert.equal(
      db.prepare('SELECT state FROM moments_jobs WHERE id=?').get(claim!.id)?.state,
      'skip',
    );
  }
});
