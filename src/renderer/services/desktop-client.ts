import type { DesktopApi } from '../../shared/contracts/app';
import type { i18n } from 'i18next';

export function createDesktopClient(i18n: i18n): DesktopApi {
  const bridge = window.limea;
  if (!bridge) throw new Error(i18n.t('errors.bridgeMissing'));

  return {
    getAppInfo: () => bridge.getAppInfo(),
    getStartupState: () => bridge.getStartupState(),
    onStartupStateChanged: (listener) => bridge.onStartupStateChanged(listener),
  };
}
