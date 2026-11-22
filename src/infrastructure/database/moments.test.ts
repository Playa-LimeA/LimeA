import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { openDatabase } from './open-database.ts';
import { BLANK_CHARACTER_ID } from '../../shared/contracts/character-library.ts';
import type { StoredCharacterRevision } from '../../application/ports/character-library-store.ts';

const minute = 60_000;
const migrationsDirectory = resolve('src/infrastructure/database/migrations');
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
  s.momentsRequest({ op: 'post', id: 'target', text: '第一场雪', mentions: [] });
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
  assert.equal(s.claimMomentAction({ now: start + minute }), null);
  const comment = s.claimMomentAction({ now: start + 5 * minute })!;
  assert.equal(comment.action, 'comment');
  assert.equal(comment.target?.id, 'user-post');
  s.settleMomentAction({ id: comment.id, outcome: 'publish', text: '我刚好在这' });
  s.momentsRequest({
    op: 'comment',
    id: 'reply',
    postId: 'user-post',
    replyTo: comment.id,
    text: '真的吗？',
  });
  s.momentsRequest({ op: 'member', characterId: '云', change: { like: 'high', comment: 'off' } });
  const like = s.claimMomentAction({ now: start + 10 * minute })!;
  assert.equal(like.action, 'like');
  s.settleMomentAction({ id: like.id, outcome: 'publish' });
  s.momentsRequest({ op: 'member', characterId: '云', change: { like: 'off', comment: 'high' } });
  const answer = s.claimMomentAction({ now: start + 15 * minute })!;
  assert.equal(answer.replyTo, 'reply');
  s.settleMomentAction({ id: answer.id, outcome: 'publish', text: '真的呀' });
  const feed = s.momentsRequest({ op: 'read' }).posts,
    p = feed.find((p) => p.id === 'user-post')!;
  assert.equal(feed.length, 2);
  assert.equal(p.likes[0]!.name, '云');
  assert.equal(p.replies[2]!.target?.id, '$user');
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

test('同帖角色间互评有上限，用户新的直接回复仍可得到回应', async (t) => {
  const { store: s } = await fixture(t);
  s.momentsRequest({ op: 'enable', enabled: true });
  s.momentsRequest({
    op: 'member',
    characterId: '小雨',
    change: { joined: true, post: 'high', comment: 'off', like: 'off' },
  });
  const start = Date.now() + minute;
  const step = (minutes: number, author: string, action: string) => {
    const job = s.claimMomentAction({ now: start + minutes * minute, random: 0.5 });
    assert.equal(job?.actor.id, author);
    assert.equal(job.action, action);
    s.settleMomentAction({ id: job.id, outcome: 'publish', text: '角色发言' + minutes });
    return job;
  };
  const post = step(0, '小雨', 'post');
  s.momentsRequest({ op: 'member', characterId: '小雨', change: { post: 'off' } });
  s.momentsRequest({
    op: 'member',
    characterId: '云',
    change: { joined: true, post: 'off', like: 'off', comment: 'high' },
  });
  const first = step(5, '云', 'comment');
  s.momentsRequest({ op: 'member', characterId: '小雨', change: { comment: 'high' } });
  assert.equal(step(10, '小雨', 'comment').replyTo, first.id);
  step(25, '云', 'comment');
  const fourth = step(30, '小雨', 'comment');
  assert.equal(s.claimMomentAction({ now: start + 50 * minute, random: 0.5 }), null);
  s.momentsRequest({
    op: 'comment',
    id: '用户直接回复',
    postId: post.id,
    replyTo: fourth.id,
    text: '我想接着问',
  });
  assert.equal(step(52, '小雨', 'comment').replyTo, '用户直接回复');
});

test('跳过或结果未知的点赞机会不会反复向模型提交同一条动态', async (t) => {
  const { store: s } = await fixture(t);
  s.momentsRequest({ op: 'enable', enabled: true });
  s.momentsRequest({
    op: 'member',
    characterId: '小雨',
    change: { joined: true, post: 'off', comment: 'off', like: 'high' },
  });
  s.momentsRequest({ op: 'post', id: 'other', text: '下雨了', mentions: [] });
  s.momentsRequest({ op: 'post', id: 'mentioned', text: '@小雨 来看看', mentions: ['小雨'] });
  const start = Date.now() + minute;
  const first = s.claimMomentAction({ now: start, random: 0.5 })!;
  assert.equal(first.target?.id, 'mentioned');
  s.settleMomentAction({ id: first.id, outcome: 'skip' });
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
  const now = Date.now() + 6 * minute;
  const old = s.claimMomentAction({ now: now - 5 * minute });
  assert.equal(old?.action, 'post');
  s.settleMomentAction({ id: old.id, outcome: 'publish', text: '角色原来的动态' });
  s.momentsRequest({
    op: 'member',
    characterId: '云',
    change: { joined: true, post: 'off', comment: 'high', like: 'off' },
  });
  const oldComment = s.claimMomentAction({ now });
  assert.equal(oldComment?.actor.id, '云');
  s.settleMomentAction({ id: oldComment.id, outcome: 'publish', text: '另一位角色的评论' });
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

test('只回应我的待处理与在途回应在退圈、切档和重启后都不会补发', async (t) => {
  const f = await fixture(t);
  const member = { op: 'member' as const, characterId: '小雨' };
  f.store.momentsRequest({
    ...member,
    change: { joined: true, post: 'high', comment: 'high', like: 'off' },
  });
  f.store.momentsRequest({ op: 'enable', enabled: true });
  f.store.momentsRequest({ op: 'pace', pace: 'respond-only' });
  const now = Date.now() + minute;
  for (const change of ['leave', 'turn-off-comment', 'mode', 'restart']) {
    const s = f.store;
    for (const state of ['在途', '待处理']) {
      s.momentsRequest({ op: 'post', id: change + state, text: '@小雨 早', mentions: ['小雨'] });
    }
    const claim = s.claimMomentAction({ now });
    assert.equal(claim?.action, 'comment');
    if (change === 'leave') {
      s.momentsRequest({ ...member, change: { joined: false } });
      s.momentsRequest({ ...member, change: { joined: true } });
    } else if (change === 'turn-off-comment') {
      s.momentsRequest({ ...member, change: { comment: 'off' } });
      s.momentsRequest({ ...member, change: { comment: 'high' } });
    } else if (change === 'mode') {
      s.momentsRequest({ op: 'pace', pace: 'regular' });
      s.momentsRequest({ op: 'pace', pace: 'respond-only' });
    } else {
      await f.restart();
      f.store.recoverMomentActions({ now });
    }
    assert.equal(f.store.validateMomentAction(claim), false);
    f.store.settleMomentAction({ id: claim.id, outcome: 'publish', text: '过期回应' });
    assert.equal(f.store.claimMomentAction({ now }), null);
    assert.ok(f.store.momentsRequest({ op: 'read' }).posts.every((p) => p.replies.length === 0));
  }
});
