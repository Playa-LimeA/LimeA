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

// 原生菜单、错误窗口和桌面通知使用系统语言。
export function tHost(
  key: Extract<
    ParseKeys<'shell'>,
    `errors.${string}` | `appMenu.${string}` | 'teamDesktopReminder.nativeBody'
  >,
): string {
  const locale = app.isReady() ? app.getLocale() : Intl.DateTimeFormat().resolvedOptions().locale;
  return instance.t(key, { lng: resolveLanguage(locale) });
}
