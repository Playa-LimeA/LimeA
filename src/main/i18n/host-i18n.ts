import { app } from 'electron';
import { createInstance } from 'i18next';
import type { ParseKeys } from 'i18next';
import { fallbackLanguage, resolveLanguage, resources } from '../../shared/i18n/resources';

const instance = createInstance();
void instance.init({
  resources,
  defaultNS: 'shell',
  fallbackLng: fallbackLanguage,
  initAsync: false,
});

// 原生错误窗口使用系统语言；后续应用设置服务负责跨进程同步用户偏好。
export function tHost(key: Extract<ParseKeys<'shell'>, `errors.${string}`>): string {
  const locale = app.isReady() ? app.getLocale() : Intl.DateTimeFormat().resolvedOptions().locale;
  return instance.t(key, { lng: resolveLanguage(locale) });
}
