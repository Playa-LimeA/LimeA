import test from 'node:test';
import assert from 'node:assert/strict';
import { canonicalGithubWrite, checkGithubRead } from './github-operations.ts';

test('GitHub host rejects credential endpoints, redirects, traversal, oversized pagination and extra headers', () => {
  const request = {
    provider: 'github',
    method: 'GET' as const,
    url: 'https://api.github.com/repos/Playa-LimeA/LimeA-Rules/issues?per_page=10',
  };
  assert.equal(checkGithubRead(request), 'page');
  for (const url of [
    'https://attacker.example/repos/a/b/issues',
    'https://api.github.com/repos/a/b/actions/secrets',
    'https://api.github.com/repos/a/b/issues?per_page=100',
    'https://api.github.com/repos/a/b/issues?page=1&page=2',
    'https://api.github.com/repos/a/b/contents/%252e%252e',
  ])
    assert.throws(() => checkGithubRead({ ...request, url }), { code: 'connection-invalid-read' });
  assert.throws(() => checkGithubRead({ ...request, headers: { Authorization: 'override' } }));
  for (const path of [
    '/login/oauth/access_token',
    '/repos/a/b/hooks',
    '/repos/a/b/contents/../issues',
    '/repos/a/b/contents/%2e%2e',
  ])
    assert.throws(() => canonicalGithubWrite({ method: 'POST', path, body: {} }), {
      code: 'connection-invalid-write',
    });
  const input = {
    method: 'PUT',
    path: '/repos/a/b/contents/test.md',
    body: { message: 'Update', content: 'aGVsbG8=', sha: 'previous' },
  };
  assert.notEqual(
    canonicalGithubWrite(input).hash,
    canonicalGithubWrite({ ...input, body: { ...input.body, content: 'd29ybGQ=' } }).hash,
  );
});

test('encoded slash references work only in registered branch, commit, compare and tag positions', () => {
  const request = (path: string) => ({
    provider: 'github',
    method: 'GET' as const,
    url: 'https://api.github.com/repos/a/b/' + path,
  });
  for (const path of [
    'branches/release%2F1.105',
    'commits/feature%2Ffoo',
    'commits/feature%2Ffoo/check-runs',
    'compare/main...feature%2Ffoo',
    'releases/tags/v1%2Ffoo',
  ])
    assert.equal(checkGithubRead(request(path)), 'page');
  for (const path of [
    'branches/feature/foo',
    'branches/feature%2F..%2Fsecret',
    'branches/%2Ffeature',
    'branches/feature%2F',
    'branches/feature%252Ffoo',
    'commits/feature%2F%2E%2E',
    'releases/tags/v1%2F%00foo',
    'contents/feature%2Fsecret.txt',
    'actions/workflows/feature%2Ffoo',
  ])
    assert.throws(() => checkGithubRead(request(path)), { code: 'connection-invalid-read' });
  assert.throws(
    () =>
      checkGithubRead({ ...request('issues'), url: 'https://api.github.com/repos/a%2Fb/c/issues' }),
    { code: 'connection-invalid-read' },
  );
});
