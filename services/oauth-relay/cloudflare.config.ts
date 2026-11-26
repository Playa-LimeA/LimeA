import { bindings, defineConfig, exports } from 'cf/config';
import * as entrypoint from './src/index.ts' with { type: 'cf-worker' };

export default defineConfig(({ mode }) => ({
  worker: {
    name: mode === 'development' ? 'limea-oauth-relay-dev' : 'limea-oauth-relay',
    entrypoint,
    compatibilityDate: '2026-11-06',
    compatibilityFlags: ['nodejs_compat'],
    workersDev: true,
    previewUrls: false,
    exports: { OAuthTransaction: exports.durableObject({ storage: 'sqlite' }) },
    env: {
      GATEWAY_ID: bindings.text(
        mode === 'development' ? 'limea-oauth-relay-dev' : 'limea-oauth-relay',
      ),
      REGISTRATION_ID: bindings.text(mode === 'development' ? 'notion-dev' : 'notion'),
      CONFIG_VERSION: bindings.text('1'),
      // Increment after a storage restore; old transactions must never dispatch again.
      STORAGE_EPOCH: bindings.text('1'),
      ACCEPT_CREATED_AFTER: bindings.text('0'),
      PUBLIC_ORIGIN: mode !== 'bootstrap' && bindings.secret(),
      NOTION_CLIENT_ID: mode !== 'bootstrap' && bindings.secret(),
      NOTION_CLIENT_SECRET: mode !== 'bootstrap' && bindings.secret(),
      GOOGLE_CLIENT_ID: mode !== 'bootstrap' && bindings.secret(),
      GOOGLE_CLIENT_SECRET: mode !== 'bootstrap' && bindings.secret(),
      TODOIST_CLIENT_ID: mode !== 'bootstrap' && bindings.secret(),
      TODOIST_CLIENT_SECRET: mode !== 'bootstrap' && bindings.secret(),
      DIDA365_CLIENT_ID: mode !== 'bootstrap' && bindings.secret(),
      DIDA365_CLIENT_SECRET: mode !== 'bootstrap' && bindings.secret(),
      BAIDU_NETDISK_CLIENT_ID: mode !== 'bootstrap' && bindings.secret(),
      BAIDU_NETDISK_CLIENT_SECRET: mode !== 'bootstrap' && bindings.secret(),
      RESULT_KEYRING: mode !== 'bootstrap' && bindings.secret(),
      FINGERPRINT_KEY: mode !== 'bootstrap' && bindings.secret(),
      DISPATCH_ENABLED: mode !== 'bootstrap' && bindings.secret(),
      REQUEST_LIMIT: bindings.rateLimit({ namespace: '1001', simple: { limit: 120, period: 60 } }),
      CREATE_LIMIT: bindings.rateLimit({ namespace: '1002', simple: { limit: 12, period: 60 } }),
      REGISTRATION_LIMIT: bindings.rateLimit({
        namespace: '1003',
        simple: { limit: 120, period: 60 },
      }),
      TRANSACTION_LIMIT: bindings.rateLimit({
        namespace: '1004',
        simple: { limit: 60, period: 60 },
      }),
    },
    // OAuth callbacks carry codes in their URL. Never collect automatic request traces.
    observability: {
      enabled: true,
      logs: { enabled: true, invocationLogs: false },
      traces: { enabled: false },
    },
  },
}));
