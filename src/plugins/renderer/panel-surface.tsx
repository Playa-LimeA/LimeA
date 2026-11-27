import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TeamOfficePanelContext } from '@limea/plugin-api/browser';
import type { PluginPanelView } from '../../shared/contracts/plugin-panels';
import { Button } from '../../ui/default/components/ui/button';

type PanelEnvironment = Pick<
  TeamOfficePanelContext,
  'language' | 'resourceBase' | 'signal' | 'onVisibilityChange'
>;
export type PanelContextFactory<Context> = (
  environment: PanelEnvironment,
  visible: () => boolean,
) => Context;

/** Common loader for trusted panel modules. Each mount owns its callbacks and abort signal. */
export function PluginPanelSurface<Context>({
  panel,
  active,
  createContext,
}: {
  panel: PluginPanelView;
  active: boolean;
  createContext: PanelContextFactory<Context>;
}) {
  const { t, i18n } = useTranslation('shell');
  const language = i18n.resolvedLanguage ?? i18n.language;
  const container = useRef<HTMLDivElement>(null);
  const activeRef = useRef(active);
  const listeners = useRef(new Set<(visible: boolean) => void>());
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [retry, setRetry] = useState(0);

  useLayoutEffect(() => {
    activeRef.current = active;
    const notify = () => {
      for (const listener of listeners.current) {
        try {
          listener(active && document.visibilityState !== 'hidden');
        } catch (error) {
          console.warn('插件可见性通知失败', error);
        }
      }
    };
    notify();
    document.addEventListener('visibilitychange', notify);
    return () => document.removeEventListener('visibilitychange', notify);
  }, [active]);

  const { id, pluginId, entry, resourceBase } = panel;
  useEffect(() => {
    const element = container.current;
    if (!element) return;
    const shadow = element.shadowRoot ?? element.attachShadow({ mode: 'open' });
    const content = document.createElement('div');
    Object.assign(content.style, {
      height: '100%',
      minHeight: '0',
      display: 'flex',
      flexDirection: 'column',
    });
    shadow.replaceChildren(content);
    const controller = new AbortController();
    const registered = listeners.current;
    const own = new Set<(visible: boolean) => void>();
    const visible = () =>
      !controller.signal.aborted && activeRef.current && document.visibilityState !== 'hidden';
    let cleanup: (() => void) | undefined;
    function revoke() {
      if (controller.signal.aborted) return;
      controller.abort();
      for (const listener of own) {
        registered.delete(listener);
        try {
          listener(false);
        } catch (error) {
          console.warn('插件可见性通知失败', error);
        }
      }
      own.clear();
      try {
        cleanup?.();
      } catch (error) {
        console.warn('插件面板清理失败', error);
      }
      shadow.replaceChildren();
    }
    setStatus('loading');
    void (async () => {
      const url = new URL(entry, resourceBase);
      if (retry) url.hash = `retry-${retry}`;
      const module = await import(/* @vite-ignore */ url.href);
      if (controller.signal.aborted) return;
      if (typeof module.mount !== 'function') throw new Error('插件面板缺少 mount 入口');
      const context = createContext(
        {
          language,
          resourceBase,
          signal: controller.signal,
          onVisibilityChange(listener) {
            controller.signal.throwIfAborted();
            own.add(listener);
            registered.add(listener);
            listener(visible());
            return () => {
              own.delete(listener);
              registered.delete(listener);
            };
          },
        },
        visible,
      );
      const result: unknown = await module.mount(content, context);
      if (controller.signal.aborted) {
        if (typeof result === 'function') result();
        return;
      }
      if (typeof result === 'function') cleanup = result as () => void;
      setStatus('ready');
    })().catch((error: unknown) => {
      if (controller.signal.aborted) return;
      console.warn('插件面板装载失败', error);
      revoke();
      setStatus('failed');
    });
    return revoke;
  }, [id, pluginId, entry, resourceBase, language, retry, createContext]);

  return (
    <div className="plugin-workspace-view">
      <div className="plugin-workspace-surface" ref={container} />
      {status !== 'ready' && (
        <div className="plugin-workspace-status" role={status === 'failed' ? 'alert' : 'status'}>
          <p>{t(status === 'failed' ? 'pluginPanels.failed' : 'pluginPanels.loading')}</p>
          {status === 'failed' && (
            <Button variant="outline" onClick={() => setRetry((value) => value + 1)}>
              {t('pluginPanels.retry')}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
