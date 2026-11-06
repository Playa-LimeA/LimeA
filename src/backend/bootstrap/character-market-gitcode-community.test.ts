import assert from 'node:assert/strict';
import test from 'node:test';
import { createGitCodeMarketCommunity } from './character-market-gitcode-community.ts';

function rows(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    id: index + 1,
    body: `评论 ${index + 1}`,
    user: index % 2 ? { login: 'reader' } : null,
    created_at: '2026-11-06T12:00:00+08:00',
  }));
}

test('GitCode 评论映射为角色社区结构，多取一条判断下一页', async () => {
  const addresses: URL[] = [];
  const community = createGitCodeMarketCommunity({
    fetch: async (url) => {
      const address = new URL(String(url));
      addresses.push(address);
      assert.equal(address.hostname, 'api.gitcode.com');
      assert.equal(
        address.pathname,
        '/api/v5/repos/Playa-LimeA/LimeA-Characters/issues/42/comments',
      );
      assert.equal(address.searchParams.get('per_page'), '21');
      assert.equal(address.searchParams.get('page'), '1');
      return Response.json(rows(21));
    },
  });
  const result = await community.comments(42, 1);
  assert.equal(result.configured, true);
  assert.equal(result.issueNumber, 42);
  assert.equal(result.comments.length, 20);
  assert.equal(result.hasNext, true);
  assert.equal(result.comments[0]?.text, '评论 1');
  assert.equal(result.comments[0]?.author, null);
  assert.equal(result.comments[1]?.author, 'reader');
  assert.equal(addresses.length, 1);
});

test('GitCode 评论限流与异常响应给出明确问题', async () => {
  const limited = createGitCodeMarketCommunity({
    fetch: async () => new Response(null, { status: 429, headers: { 'retry-after': '30' } }),
    now: () => 1_000,
  });
  assert.deepEqual((await limited.comments(42, 1)).problem, {
    kind: 'rate-limit',
    retryAt: 31_000,
  });

  const failed = createGitCodeMarketCommunity({
    fetch: async () => new Response(null, { status: 500 }),
  });
  assert.deepEqual((await failed.comments(42, 1)).problem, { kind: 'http', status: 500 });

  const offline = createGitCodeMarketCommunity({
    fetch: async () => {
      throw new TypeError('offline');
    },
  });
  assert.deepEqual((await offline.comments(42, 1)).problem, { kind: 'network' });

  const invalid = createGitCodeMarketCommunity({
    fetch: async () => Response.json([{ id: 1, body: '缺少用户字段' }]),
  });
  assert.deepEqual((await invalid.comments(42, 1)).problem, { kind: 'invalid-response' });
});
