import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

export const testBindings = {
  PUBLIC_ORIGIN: 'https://relay.example',
  NOTION_CLIENT_ID: 'test-client',
  NOTION_CLIENT_SECRET: 'test-client-secret',
  DISPATCH_ENABLED: 'true',
  // Synthetic test keys. These values must never be used by a deployed service.
  RESULT_KEYRING: JSON.stringify({
    active: 'test',
    keys: { test: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' },
  }),
  FINGERPRINT_KEY: 'AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE',
};
export default defineConfig({
  plugins: [
    cloudflareTest({ config: './cloudflare.config.ts', miniflare: { bindings: testBindings } }),
  ],
  test: { include: ['test/**/*.test.ts'], fileParallelism: false },
});
