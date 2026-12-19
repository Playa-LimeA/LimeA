import type { PluginWindowModule } from '@limea/plugin-api/browser';
import type { PluginWindowBridge } from '../../shared/contracts/plugin-windows';

const bridge = (window as Window & typeof globalThis & { limeaPluginWindow: PluginWindowBridge })
  .limeaPluginWindow;
const controller = new AbortController();
const { signal } = controller;
const listeners = new Set<(visible: boolean) => void>();
let visible = false;
let cleanup: (() => void) | undefined;
const unsubscribe = bridge.listen((event) => {
  if (event === 'dispose') {
    unsubscribe();
    controller.abort();
    listeners.clear();
    try {
      cleanup?.();
    } finally {
      bridge.disposed();
    }
    return;
  }
  visible = event === 'visible';
  for (const listener of listeners) {
    try {
      listener(visible);
    } catch {
      /* Isolate plugin listeners. */
    }
  }
});

async function mount() {
  const init = await bridge.initialize();
  signal.throwIfAborted();
  const root = document.documentElement;
  root.lang = init.language;
  root.dataset.theme = init.theme;
  root.style.colorScheme = init.theme;
  const resourceBase = new URL('/plugin/', location.href).href;
  const entry = new URL(init.entry, resourceBase);
  const module: Partial<PluginWindowModule> = await import(/* @vite-ignore */ entry.href);
  signal.throwIfAborted();
  if (typeof module.mount !== 'function') throw new Error('missing mount');
  const result = await module.mount(document.getElementById('app')!, {
    windowId: init.windowId,
    language: init.language,
    resourceBase,
    signal,
    async command(method, payload) {
      signal.throwIfAborted();
      const result = await bridge.command(method, payload);
      signal.throwIfAborted();
      return result;
    },
    close: () => bridge.close(),
    onVisibilityChange(listener) {
      signal.throwIfAborted();
      listeners.add(listener);
      listener(visible);
      return () => {
        listeners.delete(listener);
      };
    },
  });
  if (typeof result === 'function') {
    if (signal.aborted) result();
    else cleanup = result;
  }
  if (!signal.aborted) bridge.ready(true);
}
void mount().catch(() => {
  if (!signal.aborted) bridge.ready(false);
});
