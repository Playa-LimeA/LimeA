import type { BackgroundModule } from '@limea/plugin-api/browser';
import type { DesktopApi } from '../../shared/contracts/app';
import { subscribePluginsChanged } from './plugin-events';

/** 每个宿主独立持有状态；异步装载失效后只能清理自己的容器。 */
export function mountBackgroundLayer(
  services: DesktopApi,
  load: (url: string) => Promise<Partial<BackgroundModule>> = (url) =>
    import(/* @vite-ignore */ url),
): () => void {
  const layer = document.createElement('div');
  layer.className = 'limea-background-layer';
  Object.assign(layer.style, {
    position: 'fixed',
    inset: '0',
    zIndex: '-1',
    pointerEvents: 'none',
    overflow: 'hidden',
  });
  document.body.append(layer);
  let disposed = false;
  let generation = 0;
  let activeUrl: string | undefined;
  let active:
    { abort: AbortController; clean: (() => void) | undefined; node: HTMLElement } | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  const root = document.documentElement;
  let themeKnown = false;
  const clearAppearance = () => {
    delete root.dataset.backgroundActive;
    delete root.dataset.backgroundGlass;
    root.style.removeProperty('--ui-wallpaper-opacity');
    root.style.removeProperty('--ui-wallpaper-blur');
    root.style.removeProperty('--ui-wallpaper-shell-dim');
  };
  const teardown = () => {
    const old = active;
    active = undefined;
    activeUrl = undefined;
    old?.abort.abort();
    try {
      old?.clean?.();
    } catch (error) {
      console.warn('背景插件清理失败', error);
    }
    old?.node.remove();
    clearAppearance();
  };
  const refresh = async (attempt = 0): Promise<void> => {
    const request = ++generation;
    if (root.hasAttribute('data-scrapbook')) {
      teardown();
      return;
    }
    let mounting: typeof active;
    try {
      const settings = await services.getPluginSettings();
      if (disposed || request !== generation) return;
      const plugin = settings.plugins.find((p) => p.backgroundUrl);
      const url = plugin?.backgroundUrl;
      if (url === activeUrl) return;
      teardown();
      if (!url || !plugin) return;
      // 背景层先于默认界面启动。仅在有背景插件时检查初始主题，避免重启时短暂播放壁纸。
      if (!themeKnown) {
        const saved = await services.getAppearanceSettings().catch(() => null);
        if (disposed || request !== generation || saved?.colorScheme === 'scrapbook') return;
        themeKnown = true;
      }
      const instance = {
        abort: new AbortController(),
        node: document.createElement('div'),
        clean: undefined as (() => void) | undefined,
      };
      instance.node.style.cssText = 'position:absolute;inset:0';
      layer.append(instance.node);
      active = instance;
      mounting = instance;
      activeUrl = url;
      const valid = () => !disposed && active === instance && !instance.abort.signal.aborted;
      const module = await load(url);
      if (!valid()) return;
      if (typeof module.mount !== 'function') throw new Error('背景页缺少 mount 入口');
      let appearanceManaged = false;
      const clean = await module.mount(instance.node, {
        signal: instance.abort.signal,
        resourceBase: new URL('.', url).href,
        command: async (method, payload) => {
          if (!valid()) throw new Error('背景插件已停用');
          const response = await services.pluginCommand({
            pluginId: plugin.id,
            method,
            ...(payload === undefined ? {} : { payload }),
          });
          if (!valid()) throw new Error('背景插件已停用');
          return response.result;
        },
        onVisibilityChange(listener) {
          if (!valid()) return () => {};
          let nativeVisible = true;
          let revision = 0;
          const changed = () => listener(nativeVisible && document.visibilityState !== 'hidden');
          const removeWindowListener = services.onWindowStateChanged((state) => {
            revision++;
            nativeVisible = state.isVisible !== false;
            if (valid()) changed();
          });
          const initialRevision = revision;
          void services
            .getWindowState()
            .then((state) => {
              if (!valid() || revision !== initialRevision) return;
              nativeVisible = state.isVisible !== false;
              changed();
            })
            .catch(() => {});
          document.addEventListener('visibilitychange', changed, { signal: instance.abort.signal });
          instance.abort.signal.addEventListener('abort', removeWindowListener, { once: true });
          changed();
          return () => {
            removeWindowListener();
            document.removeEventListener('visibilitychange', changed);
          };
        },
        setAppearance(value) {
          appearanceManaged = true;
          if (!valid()) return;
          clearAppearance();
          if (!value) return;
          const bounded = (v: number, min: number, max: number, fallback: number) =>
            Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;
          root.dataset.backgroundActive = 'wallpaper';
          root.dataset.backgroundGlass = String(value.glass);
          root.style.setProperty(
            '--ui-wallpaper-opacity',
            `${bounded(value.opacity, 0.5, 1, 0.86) * 100}%`,
          );
          root.style.setProperty('--ui-wallpaper-blur', `${bounded(value.blur, 0, 24, 12)}px`);
          root.style.setProperty(
            '--ui-wallpaper-shell-dim',
            String(bounded(value.shellDim ?? 0, 0, 0.8, 0)),
          );
        },
      });
      if (!valid()) {
        if (typeof clean === 'function') clean();
        return;
      }
      if (typeof clean === 'function') instance.clean = clean;
      if (!appearanceManaged) root.dataset.backgroundActive = 'wallpaper';
    } catch (error) {
      if (disposed || (mounting ? active !== mounting : request !== generation)) return;
      teardown();
      console.warn('背景插件装载失败', error);
      if (attempt < 2) retry = setTimeout(() => void refresh(attempt + 1), 3000);
    }
  };
  const reload = () => {
    clearTimeout(retry);
    void refresh();
  };
  // 切换时以界面即时预览为准。保存失败回退与主动切换都走同一清理和恢复流程。
  const observer = new MutationObserver(() => {
    themeKnown = true;
    reload();
  });
  observer.observe(root, { attributes: true, attributeFilter: ['data-scrapbook'] });
  const unsubscribe = subscribePluginsChanged(reload);
  void refresh();
  return () => {
    disposed = true;
    generation++;
    clearTimeout(retry);
    observer.disconnect();
    unsubscribe();
    teardown();
    layer.remove();
  };
}
