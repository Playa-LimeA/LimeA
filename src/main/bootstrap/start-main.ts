import { app } from 'electron';
import log from 'electron-log/main';
import { prepareEarlyStartup } from './early-startup';
import { composeHost } from './compose-host';

export async function startMain(): Promise<void> {
  const early = prepareEarlyStartup();
  if (!early.isPrimary) {
    await early.dispose();
    return;
  }

  let host: ReturnType<typeof composeHost> | undefined;
  try {
    await app.whenReady();
    host = composeHost(early.dispose);
    const desktop = host;
    await host.windows.openOrFocus();
    if (host.startup.getSnapshot().phase === 'quitting') return;
    await host.backend.start();
    if (host.startup.getSnapshot().phase === 'quitting') return;
    host.startup.setPhase('shell-ready');
    early.setActivationHandler(() => {
      if (desktop.startup.getSnapshot().phase === 'quitting') return;
      void desktop.windows.openOrFocus().catch(desktop.fail);
    });
    log.info('桌面宿主已启动', { version: app.getVersion() });
  } catch (error) {
    if (host) await host.fail(error);
    else {
      await early.dispose();
      throw error;
    }
  }
}
