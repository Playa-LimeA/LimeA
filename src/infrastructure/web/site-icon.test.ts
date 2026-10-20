import assert from 'node:assert/strict';
import test from 'node:test';
import { createSiteIconLoader } from './site-icon.ts';

function fakeResponse(options: {
  url: string;
  type?: string;
  body?: Uint8Array;
  status?: number;
}): Response {
  const body = options.body ?? new Uint8Array([1, 2, 3, 4]);
  return {
    ok: (options.status ?? 200) >= 200 && (options.status ?? 200) < 300,
    status: options.status ?? 200,
    url: options.url,
    headers: new Headers({ 'content-type': options.type ?? 'image/png' }),
    body: new ReadableStream({
      start(controller) {
        controller.enqueue(body);
        controller.close();
      },
    }),
  } as unknown as Response;
}

test('site icon loads favicon once per origin and returns a data url', async () => {
  let calls = 0;
  const loader = createSiteIconLoader({
    fetch: async (url) => {
      calls += 1;
      assert.equal(url, 'https://example.com/favicon.ico');
      return fakeResponse({ url });
    },
  });
  const [first, second] = await Promise.all([
    loader.get('https://example.com/a/b'),
    loader.get('https://example.com/other'),
  ]);
  assert.match(first ?? '', /^data:image\/png;base64,/);
  assert.equal(first, second);
  assert.equal(calls, 1);
});

test('site icon rejects non-images, foreign redirects and oversized bodies', async () => {
  const nonImage = createSiteIconLoader({
    fetch: async (url) => fakeResponse({ url, type: 'text/html' }),
  });
  assert.equal(await nonImage.get('https://example.com'), null);

  const foreignRedirect = createSiteIconLoader({
    fetch: async () => fakeResponse({ url: 'https://cdn.example.net/favicon.ico' }),
  });
  assert.equal(await foreignRedirect.get('https://example.com'), null);

  const oversized = createSiteIconLoader({
    fetch: async (url) => fakeResponse({ url, body: new Uint8Array([1, 2, 3, 4]) }),
    maxBytes: 3,
  });
  assert.equal(await oversized.get('https://example.com'), null);
});

test('site icon falls back to the declared link icon in html', async () => {
  const calls: string[] = [];
  const loader = createSiteIconLoader({
    fetch: async (url) => {
      calls.push(url);
      if (url === 'https://example.com/favicon.ico')
        return fakeResponse({
          url,
          type: 'text/html; charset=utf-8',
          body: new TextEncoder().encode(
            '<html><head><link rel="icon" href="/assets/icon.png"></head></html>',
          ),
        });
      if (url === 'https://example.com/assets/icon.png') return fakeResponse({ url });
      return fakeResponse({ url, status: 404, type: 'text/plain' });
    },
  });
  const icon = await loader.get('https://example.com/post');
  assert.match(icon ?? '', /^data:image\/png;base64,/);
  assert.deepEqual(calls, [
    'https://example.com/favicon.ico',
    'https://example.com/assets/icon.png',
  ]);
});

test('site icon reads the home page when favicon.ico is missing', async () => {
  const loader = createSiteIconLoader({
    fetch: async (url) => {
      if (url === 'https://example.com/favicon.ico')
        return fakeResponse({ url, status: 404, type: 'text/plain' });
      if (url === 'https://example.com/')
        return fakeResponse({
          url,
          type: 'text/html',
          body: new TextEncoder().encode('<link rel="shortcut icon" href="/icon.ico">'),
        });
      return fakeResponse({ url, type: 'image/x-icon' });
    },
  });
  assert.match((await loader.get('https://example.com')) ?? '', /^data:image\/x-icon;base64,/);
});

test('site icon accepts same-site www redirects', async () => {
  const loader = createSiteIconLoader({
    fetch: async () => fakeResponse({ url: 'https://www.example.com/favicon.ico' }),
  });
  assert.match((await loader.get('https://example.com')) ?? '', /^data:image\/png;base64,/);
});

test('site icon allows a declared icon on a public cdn host', async () => {
  const loader = createSiteIconLoader({
    fetch: async (url) => {
      if (url === 'https://example.com/favicon.ico')
        return fakeResponse({
          url,
          type: 'text/html',
          body: new TextEncoder().encode(
            '<link rel="icon" href="https://cdn.example.net/icon.png">',
          ),
        });
      if (url === 'https://cdn.example.net/icon.png') return fakeResponse({ url });
      return fakeResponse({ url, status: 404, type: 'text/plain' });
    },
  });
  assert.match((await loader.get('https://example.com')) ?? '', /^data:image\/png;base64,/);
});

test('site icon rejects declared icons on private hosts', async () => {
  let calls = 0;
  const loader = createSiteIconLoader({
    fetch: async (url) => {
      calls += 1;
      return fakeResponse({
        url,
        type: 'text/html',
        body: new TextEncoder().encode('<link rel="icon" href="http://127.0.0.1/icon.png">'),
      });
    },
  });
  assert.equal(await loader.get('https://example.com'), null);
  assert.equal(calls, 1);
});

test('site icon caches failures and ignores unsupported urls', async () => {
  let calls = 0;
  const loader = createSiteIconLoader({
    fetch: async () => {
      calls += 1;
      throw new Error('offline');
    },
  });
  assert.equal(await loader.get('https://example.com'), null);
  assert.equal(await loader.get('https://example.com/deep/path'), null);
  assert.equal(calls, 1);

  const ignored = createSiteIconLoader({
    fetch: async () => {
      throw new Error('should not be called');
    },
  });
  assert.equal(await ignored.get('ftp://example.com'), null);
  assert.equal(await ignored.get('https://user:pass@example.com'), null);
  assert.equal(await ignored.get('not-a-url'), null);
  assert.equal(await ignored.get('http://127.0.0.1:3000'), null);
  assert.equal(await ignored.get('http://localhost'), null);
  assert.equal(await ignored.get('http://[::1]/'), null);
});
