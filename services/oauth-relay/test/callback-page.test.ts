import { exports } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { callbackPage, json } from '../src/http.ts';

describe('authorization callback page', () => {
  it.each([true, false])(
    'renders the %s outcome with isolated styles and an embedded logo',
    async (success) => {
      const response = callbackPage(success);
      const html = await response.text();
      const policy = response.headers.get('Content-Security-Policy')!;
      const nonce = /<style nonce="([\w-]{43})">/.exec(html)?.[1];
      expect(response.status).toBe(success ? 200 : 400);
      expect(response.headers.get('Content-Type')).toBe('text/html; charset=utf-8');
      expect(response.headers.get('Cache-Control')).toBe('no-store, no-transform');
      expect(response.headers.get('Referrer-Policy')).toBe('no-referrer');
      expect(html).toContain(success ? '授权已提交，请回到 LimeA' : '授权未完成，请回到 LimeA');
      expect(html).toContain('name="viewport"');
      expect(html).toContain('src="data:image/png;base64,');
      expect(html).toContain('alt="LimeA"');
      expect(html).not.toMatch(/<script|https?:\/\/|limea:\/\//i);
      expect(nonce).toBeDefined();
      expect(policy).toContain(`style-src 'nonce-${nonce}'`);
      expect(policy).toContain("default-src 'none'");
      expect(policy).toContain("frame-ancestors 'none'");
      expect(policy).toContain('img-src data:');
      expect(policy).not.toContain("'unsafe-inline'");
      expect(callbackPage(success).headers.get('Content-Security-Policy')).not.toBe(policy);
    },
  );

  it('keeps callback parameters out of the failure page and the JSON policy unchanged', async () => {
    const response = await exports.default.fetch(
      'https://relay.example/v1/registrations/notion/callback?code=private-code&state=private-state',
    );
    const html = await response.text();
    expect(response.status).toBe(400);
    expect(html).toContain('授权未完成，请回到 LimeA');
    expect(html).not.toContain('private-code');
    expect(html).not.toContain('private-state');
    expect(json({ ok: true }).headers.get('Content-Security-Policy')).not.toContain('style-src');
  });
});
