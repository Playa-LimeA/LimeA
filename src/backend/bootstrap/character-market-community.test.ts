import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createCharacterMarketCommunity } from './character-market-community.ts';

const START = Date.parse('2026-11-05T04:00:00Z');
function success(url: string | URL | Request, count = 8, headers?: HeadersInit) {
  const address = new URL(String(url));
  const issueNumber = Number(address.pathname.match(/issues\/(\d+)/)?.[1]);
  return new Response(
    JSON.stringify(
      address.pathname.endsWith('/comments')
        ? [
            {
              id: Number(address.searchParams.get('page') ?? 1),
              user: { login: 'reader' },
              body_text: '公开评论',
              created_at: '2026-11-05T03:00:00Z',
            },
          ]
        : { number: issueNumber, reactions: { '+1': count } },
    ),
    { headers },
  );
}

test('社区缓存合并并发、串行不同请求、按评论页区分并在五分钟后更新', async () => {
  let now = START;
  let calls = 0;
  let active = 0;
  let peak = 0;
  const service = createCharacterMarketCommunity({
    now: () => now,
    fetch: async (url) => {
      calls++;
      active++;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setImmediate(resolve));
      active--;
      return success(url, calls);
    },
  });
  const [likes, comments] = await Promise.all([
    Promise.all(Array.from({ length: 12 }, () => service.likes(42))),
    Promise.all(Array.from({ length: 12 }, () => service.comments(42, 1))),
  ]);
  assert.equal(calls, 2);
  assert.equal(peak, 1);
  assert.ok(likes.every((value) => value.count === likes[0]!.count));
  assert.ok(comments.every((value) => value.comments[0]?.id === 1));
  await service.comments(42, 2);
  assert.equal(calls, 3);
  now += 5 * 60_000 - 1;
  await service.likes(42);
  await service.comments(42, 1);
  assert.equal(calls, 3);
  now++;
  await service.likes(42);
  await service.comments(42, 1);
  assert.equal(calls, 5);
});

test('点赞返回刷新有三十秒下限，重复刷新仍合并为一次', async () => {
  let now = START;
  let calls = 0;
  const service = createCharacterMarketCommunity({
    now: () => now,
    fetch: async (url) => success(url, ++calls),
  });
  assert.equal((await service.likes(42)).count, 1);
  await service.likes(42, true);
  assert.equal(calls, 1);
  now += 30_000;
  const values = await Promise.all(Array.from({ length: 8 }, () => service.likes(42, true)));
  assert.equal(calls, 2);
  assert.ok(values.every((value) => value.count === 2));
});

test('主要限流对评论与点赞共享冷却，手动刷新不能绕过，时间到后才重新请求', async () => {
  let now = START;
  let calls = 0;
  const until = now + 90_000;
  const service = createCharacterMarketCommunity({
    now: () => now,
    fetch: async (url) => {
      calls++;
      return calls === 1
        ? new Response('{}', {
            status: 403,
            headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(until / 1000) },
          })
        : success(url);
    },
  });
  const [comment, likes] = await Promise.all([service.comments(42, 1), service.likes(43, true)]);
  assert.equal(calls, 1);
  assert.deepEqual(comment.problem, { kind: 'rate-limit', retryAt: until });
  assert.deepEqual(likes.problem, comment.problem);
  assert.equal(likes.count, null);
  await service.comments(44, 2);
  await service.likes(42, true);
  assert.equal(calls, 1);
  now = until;
  assert.equal((await service.likes(42, true)).count, 8);
  assert.equal(calls, 2);
});

test('读取最后一次额度成功后立即保护后续请求，已有新鲜数据仍可读取', async () => {
  let calls = 0;
  const until = START + 60_000;
  const service = createCharacterMarketCommunity({
    now: () => START,
    fetch: async (url) => {
      calls++;
      return success(url, 8, {
        'x-ratelimit-remaining': '0',
        'x-ratelimit-reset': String(until / 1000),
      });
    },
  });
  const [likes, comments] = await Promise.all([service.likes(42), service.comments(42, 1)]);
  assert.equal(likes.count, 8);
  assert.equal(likes.problem, undefined);
  assert.deepEqual(comments.problem, { kind: 'rate-limit', retryAt: until });
  assert.deepEqual(await service.likes(42), likes);
  assert.equal(calls, 1);
});

test('支持 Retry-After 秒数和日期、次级限流及缺失或无效重置时间', async () => {
  for (const example of [
    { status: 429, headers: { 'retry-after': '120' }, message: '', wait: 120_000 },
    {
      status: 403,
      headers: { 'retry-after': new Date(START + 180_000).toUTCString() },
      message: '',
      wait: 180_000,
    },
    {
      status: 403,
      headers: {},
      message: 'You have exceeded a secondary rate limit.',
      wait: 60_000,
    },
    {
      status: 403,
      headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': 'invalid' },
      message: '',
      wait: 60_000,
    },
    {
      status: 429,
      headers: {
        'retry-after': '120',
        'x-ratelimit-remaining': '0',
        'x-ratelimit-reset': String((START + 240_000) / 1000),
      },
      message: '',
      wait: 240_000,
    },
  ]) {
    const service = createCharacterMarketCommunity({
      now: () => START,
      fetch: async () =>
        new Response(JSON.stringify({ message: example.message }), {
          status: example.status,
          headers: example.headers as Record<string, string>,
        }),
    });
    assert.deepEqual((await service.comments(42, 1)).problem, {
      kind: 'rate-limit',
      retryAt: START + example.wait,
    });
  }
  let now = START;
  const repeated = createCharacterMarketCommunity({
    now: () => now,
    fetch: async () => new Response('{}', { status: 429 }),
  });
  assert.deepEqual((await repeated.likes(42)).problem, {
    kind: 'rate-limit',
    retryAt: now + 60_000,
  });
  now += 60_000;
  assert.deepEqual((await repeated.likes(42)).problem, {
    kind: 'rate-limit',
    retryAt: now + 120_000,
  });
});

test('普通拒绝、缺失议题、网络和数据错误不误报为限流', async () => {
  for (const status of [403, 404, 500]) {
    let calls = 0;
    const service = createCharacterMarketCommunity({
      fetch: async () => {
        calls++;
        return new Response('{}', { status });
      },
    });
    assert.deepEqual((await service.comments(42, 1)).problem, { kind: 'http', status });
    await service.likes(43);
    assert.equal(calls, 2);
  }
  const network = createCharacterMarketCommunity({
    fetch: async () => {
      throw new TypeError('fetch failed');
    },
  });
  assert.deepEqual((await network.likes(42)).problem, { kind: 'network' });
  const invalid = createCharacterMarketCommunity({ fetch: async () => new Response('not JSON') });
  assert.deepEqual((await invalid.comments(42, 1)).problem, { kind: 'invalid-response' });
});

test('失败保留旧评论与点赞并标注缓存，二十四小时后不再回退旧数据', async () => {
  let now = START;
  let failing = false;
  const service = createCharacterMarketCommunity({
    now: () => now,
    fetch: async (url) => {
      if (failing) throw new TypeError('offline');
      return success(url);
    },
  });
  const initialComments = await service.comments(42, 1);
  await service.likes(42);
  now += 5 * 60_000;
  failing = true;
  const comments = await service.comments(42, 1);
  assert.deepEqual(comments.comments, initialComments.comments);
  assert.equal(comments.cachedAt, START);
  assert.deepEqual(comments.problem, { kind: 'network' });
  assert.deepEqual(await service.likes(42), {
    issueNumber: 42,
    count: 8,
    cachedAt: START,
    problem: { kind: 'network' },
  });
  now = START + 24 * 60 * 60_000;
  assert.equal((await service.likes(42)).count, null);
  assert.deepEqual((await service.comments(42, 1)).comments, []);
});

test('缓存和共享限流在重建服务后仍生效，损坏文件不阻断正常读取', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-community-cache-'));
  let now = START;
  let calls = 0;
  let limited = false;
  const until = START + 10 * 60_000;
  const options = {
    cacheDirectory: directory,
    now: () => now,
    fetch: async (url: string | URL | Request) => {
      calls++;
      return limited
        ? new Response('{}', {
            status: 403,
            headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(until / 1000) },
          })
        : success(url);
    },
  };
  try {
    const first = createCharacterMarketCommunity(options);
    await first.likes(42);
    await first.comments(42, 1);
    const restarted = createCharacterMarketCommunity(options);
    assert.equal((await restarted.likes(42)).count, 8);
    assert.equal((await restarted.comments(42, 1)).comments.length, 1);
    assert.equal(calls, 2);
    now += 5 * 60_000;
    limited = true;
    const stale = await restarted.likes(42);
    assert.equal(stale.cachedAt, START);
    assert.deepEqual(stale.problem, { kind: 'rate-limit', retryAt: until });
    const restartedAgain = createCharacterMarketCommunity(options);
    assert.equal((await restartedAgain.comments(42, 1)).cachedAt, START);
    assert.deepEqual((await restartedAgain.likes(43)).problem, stale.problem);
    assert.equal(calls, 3);
    const saved = JSON.parse(await readFile(join(directory, 'community-cache.json'), 'utf8'));
    assert.equal(saved.blockedUntil, until);
    assert.equal(saved.entries.length, 2);
    now = until;
    limited = false;
    assert.equal((await restartedAgain.likes(43)).count, 8);
    await writeFile(join(directory, 'community-cache.json'), '{bad json');
    assert.equal((await createCharacterMarketCommunity(options).likes(42)).count, 8);
    assert.equal(calls, 5);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('分页缓存独立，错误响应不会覆盖成功结果，缓存目录不可写时仍可读取', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-community-file-'));
  try {
    const path = join(directory, 'not-directory');
    await writeFile(path, 'file');
    let now = START;
    let malformed = false;
    const service = createCharacterMarketCommunity({
      cacheDirectory: path,
      now: () => now,
      fetch: async (url) => (malformed ? new Response('{}') : success(url)),
    });
    assert.equal((await service.comments(42, 1)).comments[0]?.id, 1);
    assert.equal((await service.comments(42, 2)).comments[0]?.id, 2);
    now += 5 * 60_000;
    malformed = true;
    const result = await service.comments(42, 2);
    assert.equal(result.comments[0]?.id, 2);
    assert.equal(result.cachedAt, START);
    assert.deepEqual(result.problem, { kind: 'invalid-response' });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
