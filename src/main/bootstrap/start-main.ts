import { app } from 'electron';
import log from 'electron-log/main';
import { prepareEarlyStartup } from './early-startup';
import { composeHost } from './compose-host';
import { openFirstLaunchState } from '../settings/first-launch-state';

export async function startMain(): Promise<void> {
  const early = prepareEarlyStartup();
  if (!early.isPrimary) {
    await early.dispose();
    return;
  }

  let host: ReturnType<typeof composeHost> | undefined;
  try {
    await app.whenReady();
    // 新安装的待配置状态必须先于 SQLite 初始化持久化。
    const firstLaunchState = await openFirstLaunchState(app.getPath('userData'));
    host = composeHost(early.dispose, firstLaunchState);
    early.setActivationHandler(host.activate);
    await host.windows.openOrFocus();
    if (host.startup.getSnapshot().phase === 'quitting') return;
    await host.backend.start();
    if (host.startup.getSnapshot().phase === 'quitting') return;
    host.startup.setPhase('shell-ready');
    log.info('桌面宿主已启动', { version: app.getVersion() });
  } catch (error) {
    if (host) await host.fail(error);
    else {
      await early.dispose();
      throw error;
    }
  }
}
