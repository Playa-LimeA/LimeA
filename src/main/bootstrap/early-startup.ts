import { registerPluginScheme } from '../plugins/plugin-resources';
import { mkdirSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { app } from 'electron';
import { tHost } from '../i18n/host-i18n';

export interface EarlyStartup {
  isPrimary: boolean;
  setActivationHandler(handler: () => void): void;
  dispose(): Promise<void>;
}

export function prepareEarlyStartup(): EarlyStartup {
  registerPluginScheme();
  app.setName('LimeA');
  if (process.platform === 'win32') {
    // Keep the installed shortcut and notification activator stable across upgrades.
    app.setAppUserModelId(app.isPackaged ? 'com.limea.desktop' : process.execPath);
    if (app.isPackaged) app.setToastActivatorCLSID('{F9AC7B8D-D1CF-43CF-B4BA-86DE829D56AE}');
  }

  // 开发和测试隔离数据目录；发布版始终使用 Electron 的标准目录。
  const userData = process.env['LIMEA_USER_DATA_DIR'];
  if (process.defaultApp && userData) {
    if (!isAbsolute(userData)) throw new Error(tHost('errors.userDataPath'));
    mkdirSync(userData, { recursive: true });
    app.setPath('userData', userData);
  }

  let activationHandler: (() => void) | undefined;
  let activationPending = false;
  const onSecondInstance = (): void => {
    if (activationHandler) activationHandler();
    else activationPending = true;
  };

  app.on('second-instance', onSecondInstance);
  const isPrimary = app.requestSingleInstanceLock();
  if (!isPrimary) app.quit();

  return {
    isPrimary,
    setActivationHandler(handler) {
      activationHandler = handler;
      if (activationPending) {
        activationPending = false;
        handler();
      }
    },
    async dispose() {
      app.removeListener('second-instance', onSecondInstance);
      activationHandler = undefined;
    },
  };
}
