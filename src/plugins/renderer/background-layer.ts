import type { BackgroundModule } from '@limea/plugin-api/browser';
import type { DesktopApi } from '../../shared/contracts/app';
import { notifyPluginsChanged } from './plugin-events';

// 背景层是追加式插槽：宿主持有这个 fixed 图层，插件背景页挂进来，
// 不参与 UI 插件的整体替换。渲染失败静默回退到默认界面背景。
const INITIAL_RETRY_MS = 3000;
const INITIAL_RETRY_LIMIT = 3;

let layer: HTMLDivElement | undefined;
let activeUrl: string | undefined;
let controller: AbortController | undefined;
let cleanup: (() => void) | undefined;
let refreshQueued = false;
let disposed = false;
const changeListeners = new Set<() => void>();

/** 插件状态变化后由设置页调用，驱动背景层重新对齐当前激活的背景插件。 */
export function notifyBackgroundChanged(): void {
  notifyPluginsChanged();
  for (const listener of changeListeners) listener();
}

function teardown(): void {
  try {
    cleanup?.();
  } catch (error) {
    console.warn('背景插件清理失败', error);
  }
  cleanup = undefined;
  controller?.abort();
  controller = undefined;
  activeUrl = undefined;
  layer?.replaceChildren();
  delete document.documentElement.dataset.backgroundActive;
}

async function refresh(services: DesktopApi): Promise<void> {
  if (disposed || !layer) return;
  const settings = await services.getSearchSettings();
  const url = settings.plugins.find((p) => p.backgroundUrl)?.backgroundUrl;
  if (disposed || !layer || url === activeUrl) return;
  teardown();
  if (!url) return;
  const state = new AbortController();
  controller = state;
  try {
    const module = (await import(/* @vite-ignore */ url)) as Partial<BackgroundModule>;
    if (state.signal.aborted) return;
    if (typeof module.mount !== 'function') throw new Error('背景页缺少 mount 入口');
    const result = await module.mount(layer, { signal: state.signal });
    if (state.signal.aborted) {
      if (typeof result === 'function') result();
      return;
    }
    if (typeof result === 'function') cleanup = result;
    activeUrl = url;
    document.documentElement.dataset.backgroundActive = 'wallpaper';
  } catch (error) {
    if (!state.signal.aborted) {
      console.warn('背景插件装载失败', error);
      teardown();
    }
  }
}

function requestRefresh(services: DesktopApi): void {
  if (refreshQueued || disposed) return;
  refreshQueued = true;
  void refresh(services)
    .catch((error: unknown) => console.warn('背景状态获取失败', error))
    .finally(() => {
      refreshQueued = false;
    });
}

export function mountBackgroundLayer(services: DesktopApi): () => void {
  layer = document.createElement('div');
  layer.className = 'limea-background-layer';
  // 固定图层贴住窗口最底层；指针事件全部穿透，避免挡住聊天界面。
  Object.assign(layer.style, {
    position: 'fixed',
    inset: '0',
    zIndex: '-1',
    pointerEvents: 'none',
    overflow: 'hidden',
  } satisfies Partial<CSSStyleDeclaration>);
  document.body.append(layer);
  const listener = () => requestRefresh(services);
  changeListeners.add(listener);
  // 启动期后台可能尚未就绪：有限次延迟重试，之后仍以设置页操作触发的刷新为准。
  let retries = 0;
  const initial = () => {
    if (disposed || activeUrl) return;
    void refresh(services).catch(() => {
      retries += 1;
      if (retries < INITIAL_RETRY_LIMIT && !disposed && !activeUrl)
        setTimeout(initial, INITIAL_RETRY_MS);
    });
  };
  initial();
  return () => {
    disposed = true;
    changeListeners.delete(listener);
    teardown();
    layer?.remove();
    layer = undefined;
  };
}
