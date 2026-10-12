import { createDesktopClient } from '../services/desktop-client';
import { createUiHost } from '../../plugins/renderer/ui-host';
import { defaultUi } from '../../ui/default';
import { showRecovery } from '../recovery/show-recovery';
import { createRendererI18n } from '../i18n/create-renderer-i18n';

export function startRenderer(container: HTMLElement): () => void {
  const localization = createRendererI18n();
  let host: ReturnType<typeof createUiHost> | undefined;
  let disposed = false;

  void localization.ready
    .then(async () => {
      if (disposed) return;
      host = createUiHost(
        container,
        createDesktopClient(localization.instance),
        localization.instance,
      );
      await host.replace(defaultUi);
    })
    .catch((error: unknown) => {
      if (!disposed) showRecovery(container, error, localization.instance);
    });

  return () => {
    disposed = true;
    localization.dispose();
    void host?.dispose().catch((error: unknown) => console.error('界面清理失败', error));
  };
}
