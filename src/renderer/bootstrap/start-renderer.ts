import { createDesktopClient } from '../services/desktop-client';
import { createUiHost } from '../../plugins/renderer/ui-host';
import { mountBackgroundLayer } from '../../plugins/renderer/background-layer';
import { defaultUi } from '../../ui/default';
import { showRecovery } from '../recovery/show-recovery';
import { createRendererI18n, readRendererSurface } from '../i18n/create-renderer-i18n';

export function startRenderer(container: HTMLElement): () => void {
  const localization = createRendererI18n();
  let host: ReturnType<typeof createUiHost> | undefined;
  let disposed = false;

  // 背景层独立于 UI 插件：装载失败不阻塞聊天界面，仍落在默认背景上。
  // 引导窗口和游戏中心窗口不能调用插件接口，因此只在工作区主窗口装载背景层。
  let background: ReturnType<typeof mountBackgroundLayer> | undefined;
  if (readRendererSurface() === 'workspace') {
    try {
      background = mountBackgroundLayer(createDesktopClient(localization.instance));
    } catch (error) {
      console.warn('背景层初始化失败', error);
    }
  }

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
    background?.();
    localization.dispose();
    void host?.dispose().catch((error: unknown) => console.error('界面清理失败', error));
  };
}
