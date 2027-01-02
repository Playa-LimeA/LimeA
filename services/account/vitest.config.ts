import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

// 测试专用的假密钥，部署环境不得使用。
export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      config: './cloudflare.config.ts',
      miniflare: {
        bindings: {
          CODE_KEY: 'test-code-key',
          IP_KEY: 'test-ip-key',
          RESEND_API_KEY: 'test-resend-key',
          TEST_MIGRATIONS: await readD1Migrations('./migrations'),
        },
      },
    })),
  ],
  test: { include: ['test/**/*.test.ts'], fileParallelism: false },
});
