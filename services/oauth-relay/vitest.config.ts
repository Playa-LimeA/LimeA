import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

export const testBindings = {
  PUBLIC_ORIGIN: 'https://relay.example',
  NOTION_CLIENT_ID: 'test-client',
  NOTION_CLIENT_SECRET: 'test-client-secret',
  GOOGLE_CLIENT_ID: 'test-google-client',
  GOOGLE_CLIENT_SECRET: 'test-google-secret',
  TODOIST_CLIENT_ID: 'test-todoist-client',
  TODOIST_CLIENT_SECRET: 'test-todoist-secret',
  DIDA365_CLIENT_ID: 'test-dida365-client',
  DIDA365_CLIENT_SECRET: 'test-dida365-secret',
  BAIDU_NETDISK_CLIENT_ID: 'test-baidu-client',
  BAIDU_NETDISK_CLIENT_SECRET: 'test-baidu-secret',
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
