import assert from 'node:assert/strict';
import test from 'node:test';
import { deepseekProvider } from './deepseek.ts';

const signal = new AbortController().signal;

function context(options: {
  apiKey?: string | null;
  response?: unknown;
  calls?: Array<{ path: string; body: unknown; headers?: Readonly<Record<string, string>> }>;
}) {
  return {
    signal,
    options: {},
    credentials: { getApiKey: async () => options.apiKey ?? null },
    http: {
      post: async (path: string, body: unknown, headers?: Readonly<Record<string, string>>) => {
        options.calls?.push({ path, body, ...(headers ? { headers } : {}) });
        return options.response;
      },
    },
  };
}

test('deepseek provider requires a key before it is ready', () => {
  assert.deepEqual(
    deepseekProvider.checkConfig({
      endpoint: 'https://api.deepseek.com/',
      credentialConfigured: false,
      options: {},
    }),
    { status: 'unconfigured', reason: 'search-key-required' },
  );
  assert.deepEqual(
    deepseekProvider.checkConfig({
      endpoint: 'https://api.deepseek.com/',
      credentialConfigured: true,
      options: {},
    }),
    { status: 'ready' },
  );
});

test('deepseek provider posts a bounded search and maps result fields', async () => {
  const calls: Array<{ path: string; body: unknown; headers?: Readonly<Record<string, string>> }> =
    [];
  const result = await deepseekProvider.search(
    { query: 'DeepSeek V4', maxResults: 5 },
    context({
      apiKey: 'search-key',
      calls,
      response: {
        results: [
          { title: 'A', url: 'https://example.com/a', snippet: 'short' },
          { title: 'B', url: 'https://example.com/b', summary: 'long summary' },
        ],
      },
    }),
  );
  assert.deepEqual(calls, [
    {
      path: 'v1/tools/search',
      body: { query: 'DeepSeek V4', count: 5 },
      headers: { Authorization: 'Bearer search-key' },
    },
  ]);
  assert.deepEqual(result.sources, [
    { title: 'A', url: 'https://example.com/a', snippet: 'short' },
    { title: 'B', url: 'https://example.com/b', snippet: 'long summary' },
  ]);
});

test('deepseek provider rejects missing keys and malformed responses', async () => {
  await assert.rejects(
    deepseekProvider.search({ query: 'x', maxResults: 5 }, context({ apiKey: null })),
    { code: 'search-key-required' },
  );
  await assert.rejects(
    deepseekProvider.search(
      { query: 'x', maxResults: 5 },
      context({ apiKey: 'key', response: { data: { results: [] } } }),
    ),
    { code: 'search-invalid-response' },
  );
});
