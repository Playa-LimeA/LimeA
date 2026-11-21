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
async function fixture(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'limea-moments-'));
  const options = { databasePath: join(directory, 'data.sqlite'), migrationsDirectory };
  let database = await openDatabase(options);
  t.after(async () => {
    database.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 });
  });
  database.store.initializeCharacterLibrary([card(BLANK_CHARACTER_ID), card('小雨'), card('云')]);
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
