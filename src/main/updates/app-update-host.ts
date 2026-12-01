import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { app, dialog, shell } from 'electron';
import type { BrowserWindow } from 'electron';
import log from 'electron-log/main';
import type { CharacterMarketSource } from '../../shared/contracts/character-market';
import type { AppUpdateSnapshot } from '../../shared/contracts/app-updates';
import { tHost } from '../i18n/host-i18n';
import { createAppUpdateService } from './app-update-service';
import { createInstallAttemptStore } from './install-attempt';
import { getUpdateReleasePageUrl, parseUpdateTrust } from './update-manifest';
import type { UpdateTrust } from './update-manifest';
import { createWindowsUpdater } from './windows-updater';

declare const __LIMEA_APP_UPDATE_TRUST__: string;

interface AppUpdateHostOptions {
  getWindow(): BrowserWindow | undefined;
  readSource(): Promise<CharacterMarketSource>;
  quitForUpdate(afterCleanup: () => Promise<void>): boolean;
  publish(snapshot: AppUpdateSnapshot): void;
}

function readTrust(): UpdateTrust | undefined {
  if (typeof __LIMEA_APP_UPDATE_TRUST__ === 'undefined' || !__LIMEA_APP_UPDATE_TRUST__) return;
  try {
    return parseUpdateTrust(JSON.parse(__LIMEA_APP_UPDATE_TRUST__));
  } catch (error) {
    log.warn('应用更新配置无效', error);
  }
}

function isSupportedInstall(): boolean {
  // electron-builder 的 NSIS 安装器将卸载程序写入安装目录，解包构建没有该文件。
  return (
    app.isPackaged &&
    process.platform === 'win32' &&
    process.arch === 'x64' &&
    existsSync(join(dirname(app.getPath('exe')), 'Uninstall LimeA.exe')) &&
    existsSync(join(process.resourcesPath, 'app-update.yml'))
  );
}

export function createAppUpdateHost(options: AppUpdateHostOptions) {
  const trust = readTrust();
  const updater =
    trust && isSupportedInstall()
      ? createWindowsUpdater(trust, (error) => service.reportUpdaterError(error))
      : undefined;

  const service = createAppUpdateService({
    currentVersion: app.getVersion(),
    ...(updater ? { updater } : {}),
    attempts: createInstallAttemptStore(
      join(app.getPath('userData'), 'settings', 'app-update-attempt.json'),
    ),
    readSource: options.readSource,
    releasePage: (source, version) => trust && getUpdateReleasePageUrl(trust, source, version),
    openExternal: (target) => shell.openExternal(target),
    async confirmInstall(release, signal) {
      const window = options.getWindow();
      if (!window || window.isDestroyed()) return false;
      const result = await dialog.showMessageBox(window, {
        type: 'question',
        title: tHost('appUpdates.confirmTitle'),
        message: `${tHost('appUpdates.confirmTitle')} (${release.version})`,
        detail: tHost('appUpdates.confirmDetail'),
        buttons: [tHost('appUpdates.later'), tHost('appUpdates.restartInstall')],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
        signal,
      });
      return result.response === 1;
    },
    quitForUpdate: options.quitForUpdate,
    publish: options.publish,
    log: (error) => log.warn('应用更新操作失败', error),
  });
  return service;
}
