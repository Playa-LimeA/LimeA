import { bindings, defineConfig, exports, triggers } from 'cf/config';
import * as entrypoint from './src/index.ts' with { type: 'cf-worker' };

const LOCAL_DATABASE_ID = '00000000-0000-4000-8000-000000000001';

export default defineConfig(({ mode }) => {
  const development = mode === 'development';
  const name = development ? 'limea-account-dev' : 'limea-account';
  // bootstrap：首次部署时服务还不存在，填不了密钥；此模式不声明密钥，接口返回 503。
  const secrets = mode !== 'bootstrap';
  return {
    worker: {
      name,
      entrypoint,
      exports: { PasswordObject: exports.durableObject({ storage: 'sqlite' }) },
      compatibilityDate: '2026-11-06',
      workersDev: false,
      previewUrls: false,
      triggers: [triggers.scheduled({ schedule: '17 * * * *' })],
      env: {
        PASSWORDS: bindings.durableObject({ worker: name, exportName: 'PasswordObject' }),
        // 本地迁移命令只认 ID，开发模式用占位值。正式库的 ID 不是密钥。
        DB: bindings.d1(
          development
            ? { name: 'limea-account-dev', id: LOCAL_DATABASE_ID }
            : { name: 'limea-account', id: 'd19aa462-a942-468f-ad59-b6b8a60a8637' },
        ),
        // 唯一允许的网页来源。开发模式是官网的 Vite 地址。
        WEB_ORIGIN: bindings.text(development ? 'http://localhost:5173' : 'https://playalimea.cn'),
        // log：验证码只打印在本机终端，不发信。生产固定为 resend。
        MAIL_MODE: bindings.text(development ? 'log' : 'resend'),
        MAIL_FROM: bindings.text('LimeA <login@mail.playalimea.cn>'),
        CODE_KEY: secrets && bindings.secret(),
        IP_KEY: secrets && bindings.secret(),
        RESEND_API_KEY: secrets && !development && bindings.secret(),
        REQUEST_LIMIT: bindings.rateLimit({
          namespace: '2001',
          simple: { limit: 120, period: 60 },
        }),
        CAPTCHA_LIMIT: bindings.rateLimit({ namespace: '2002', simple: { limit: 20, period: 60 } }),
      },
      // 请求里有邮箱、验证码和会话令牌，不自动记录调用和链路。
      observability: {
        enabled: true,
        logs: { enabled: true, invocationLogs: false },
        traces: { enabled: false },
      },
    },
  };
});
