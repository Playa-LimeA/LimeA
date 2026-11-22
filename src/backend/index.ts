// eslint-disable-next-line no-restricted-imports -- 仅在 Electron 后台入口装配系统代理传输。
import { net } from 'electron/utility';
import { startBackend } from './bootstrap/start-backend';

startBackend((input, init) =>
  net.fetch(input instanceof URL ? input.href : input, {
    ...init,
    credentials: 'omit',
    // Electron 的默认重定向会跨源保留 Authorization。
    redirect: 'error',
  }),
);
