import { app, dialog } from 'electron';
import log from 'electron-log/main';
import { tHost } from '../i18n/host-i18n';

export function handleStartupFailure(error: unknown): void {
  log.error('桌面宿主启动失败', error);
  dialog.showErrorBox(
    tHost('errors.startupTitle'),
    error instanceof Error ? error.message : String(error),
  );
  app.exit(1);
}
