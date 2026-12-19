import { useEffect, useState, type ReactPortal } from 'react';
import { useTranslation } from 'react-i18next';
import type { PluginPageModule } from '@limea/plugin-api/browser';
import type { PageConnections } from '@limea/plugin-api';
import type { PluginManagementApi } from '../../shared/contracts/plugin-management';
import { Button } from '../../ui/default/components/ui/button';
import { windowAccess } from './open-window';
import { createSettingsControls } from './settings-controls';

/** Shared module lifecycle for full pages and legacy settings surfaces. */
export function PluginSurface({
  pluginId,
  entry,
  resourceBase,
  services,
  connections,
  windows,
}: {
  pluginId: string;
  windows?: import('../../shared/contracts/plugin-windows').PluginWindowView | undefined;
  entry: string;
  resourceBase: string;
  services: PluginManagementApi;
  connections?: PageConnections | undefined;
}) {
  const { t, i18n } = useTranslation('shell');
  const language = i18n.resolvedLanguage ?? i18n.language;
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  const [portals, setPortals] = useState<ReactPortal[]>([]);
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!element) return;
    const shadow = element.shadowRoot ?? element.attachShadow({ mode: 'open' });
    const content = document.createElement('div');
    shadow.replaceChildren(content);
    const controller = new AbortController();
    const controls = createSettingsControls(element, shadow, controller.signal, setPortals);
    const subscriptions = new Set<() => void>();
    let cleanup: (() => void) | undefined;
    setStatus('loading');
    void (async () => {
      const url = new URL(entry, resourceBase);
      if (retry) url.hash = `retry-${retry}`;
      const module = (await import(/* @vite-ignore */ url.href)) as Partial<PluginPageModule>;
      if (controller.signal.aborted) return;
      if (typeof module.mount !== 'function') throw new Error('plugin-page-mount-missing');
      const result = await module.mount(content, {
        language,
        resourceBase,
        signal: controller.signal,
        ...windowAccess(
          services,
          pluginId,
          windows,
          language,
          () =>
            !controller.signal.aborted && element.isConnected && !!element.getClientRects().length,
        ),
        controls,
        async command(method, payload) {
          controller.signal.throwIfAborted();
          const reply = await services.pluginCommand({
            pluginId,
            method,
            ...(payload === undefined ? {} : { payload }),
          });
          controller.signal.throwIfAborted();
          return reply.result;
        },
        ...(connections
          ? {
              connections: {
                async request(input) {
                  controller.signal.throwIfAborted();
                  // Granting access remains a host-owned user action, never a plugin command.
                  if (
                    ![
                      'view',
                      'authorize',
                      'resume',
                      'cancel',
                      'refresh',
                      'disconnect',
                      'manage',
                      'install',
                    ].includes(input.action)
                  )
                    throw new Error('connection-access-denied');
                  const reply = await connections.request(input);
                  controller.signal.throwIfAborted();
                  return reply;
                },
                subscribe(listener) {
                  controller.signal.throwIfAborted();
                  const unsubscribe = connections.subscribe((value) => {
                    if (!controller.signal.aborted) listener(value);
                  });
                  subscriptions.add(unsubscribe);
                  return () => {
                    subscriptions.delete(unsubscribe);
                    unsubscribe();
                  };
                },
              } satisfies PageConnections,
            }
          : {}),
      });
      if (typeof result === 'function') {
        if (controller.signal.aborted) {
          result();
          return;
        }
        cleanup = result;
      }
      if (!controller.signal.aborted) setStatus('ready');
    })().catch(() => {
      if (!controller.signal.aborted) {
        controller.abort();
        for (const unsubscribe of subscriptions) unsubscribe();
        subscriptions.clear();
        shadow.replaceChildren();
        setStatus('failed');
      }
    });
    return () => {
      controller.abort();
      for (const unsubscribe of subscriptions) unsubscribe();
      try {
        cleanup?.();
      } catch {
        /* unmount must not break navigation */
      }
      shadow.replaceChildren();
    };
  }, [
    element,
    entry,
    resourceBase,
    pluginId,
    services,
    connections,
    language,
    retry,
    windows?.activationId,
  ]);
  return (
    <>
      <div className="plugin-surface" ref={setElement} />
      {portals}
      {status === 'loading' && <p role="status">{t('pluginPanels.loading')}</p>}
      {status === 'failed' && (
        <div role="alert" className="plugin-detail-feedback">
          <p>{t('pluginPanels.failed')}</p>
          <Button variant="outline" onClick={() => setRetry((value) => value + 1)}>
            {t('pluginManager.retry')}
          </Button>
        </div>
      )}
    </>
  );
}
