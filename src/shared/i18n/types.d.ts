import 'i18next';
import type { zhCN } from './locales/zh-CN';

declare module 'i18next' {
  interface CustomTypeOptions {
    defaultNS: 'shell';
    returnNull: false;
    strictKeyChecks: true;
    resources: { shell: typeof zhCN };
  }
}
