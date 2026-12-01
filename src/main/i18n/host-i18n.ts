import { app } from 'electron';
import { createInstance } from 'i18next';
import type { ParseKeys } from 'i18next';
import { resolveLanguage, type InterfaceLanguage } from '../../shared/contracts/interface-language';
import { fallbackLanguage, resources } from '../../shared/i18n/resources';

const instance = createInstance();
void instance.init({
  resources,
  defaultNS: 'shell',
  fallbackLng: fallbackLanguage,
  initAsync: false,
});

// 原生菜单、错误窗口和桌面通知使用系统语言。
export function getSystemLanguage(): InterfaceLanguage {
  return resolveLanguage(
    app.isReady() ? app.getLocale() : Intl.DateTimeFormat().resolvedOptions().locale,
  );
}

export function tHost(
  key: Extract<
    ParseKeys<'shell'>,
    | `errors.${string}`
    | `appMenu.${string}`
    | 'appUpdates.confirmTitle'
    | 'appUpdates.confirmDetail'
    | 'appUpdates.later'
    | 'appUpdates.restartInstall'
    | 'teamDesktopReminder.nativeBody'
  >,
): string {
  return instance.t(key, { lng: getSystemLanguage() });
}
