import { useEffect, useState, type ReactPortal } from 'react';
import { useTranslation } from 'react-i18next';
import { tabbable } from 'tabbable';
import type { SettingsPanelModule } from '@limea/plugin-api/browser';
import type {
  PluginManagementApi,
  PluginSettingsView,
} from '../../shared/contracts/plugin-management';
import { Button } from '../../ui/default/components/ui/button';
import { createSettingsControls } from './settings-controls';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '../../ui/default/components/ui/dialog';

export function PluginSettingsDialog({
  plugin,
  services,
  onClose,
  onRestoreFocus,
}: {
  plugin: PluginSettingsView['plugins'][number];
  services: PluginManagementApi;
  onClose: () => void;
  onRestoreFocus: () => void;
}) {
  const { t, i18n } = useTranslation('shell');
  const [retry, setRetry] = useState(0);
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [controlPortals, setControlPortals] = useState<ReactPortal[]>([]);
  const language = i18n.resolvedLanguage ?? i18n.language;
  const entry = plugin.settingsPanel?.entry;
  const resourceBase = plugin.settingsPanel?.resourceBase;
  const pluginId = plugin.id;
  // Dialog content mounts through a portal after the initial render.
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!element || !entry || !resourceBase) return;
    const shadow = element.shadowRoot ?? element.attachShadow({ mode: 'open' });
    const content = document.createElement('div');
    shadow.replaceChildren(content);
    const controller = new AbortController();
    const controls = createSettingsControls(element, shadow, controller.signal, setControlPortals);
    let cleanup: (() => void) | undefined;
    setStatus('loading');
    void (async () => {
      const url = new URL(entry, resourceBase);
      if (retry) url.hash = `retry-${retry}`;
      const module = (await import(/* @vite-ignore */ url.href)) as Partial<SettingsPanelModule>;
      if (controller.signal.aborted) return;
      if (typeof module.mount !== 'function') throw new Error('插件设置缺少 mount 入口');
      const result = await module.mount(content, {
        language,
        resourceBase,
        signal: controller.signal,
        controls,
        async command(method, payload) {
          controller.signal.throwIfAborted();
          const response = await services.pluginCommand({
            pluginId,
            method,
            ...(payload === undefined ? {} : { payload }),
          });
          controller.signal.throwIfAborted();
          return response.result;
        },
      });
      if (typeof result === 'function') {
        if (controller.signal.aborted) {
          result();
          return;
        }
        cleanup = result;
      }
      if (!controller.signal.aborted) setStatus('ready');
    })().catch((error: unknown) => {
      if (!controller.signal.aborted) {
        console.warn('插件设置装载失败', error);
        controller.abort();
        shadow.replaceChildren();
        setStatus('failed');
      }
    });
    return () => {
      controller.abort();
      try {
        cleanup?.();
      } catch (error) {
        console.warn('插件设置清理失败', error);
      } finally {
        shadow.replaceChildren();
      }
    };
  }, [element, entry, resourceBase, pluginId, services, language, retry]);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        className="plugin-settings-dialog"
        onKeyDown={(event) => {
          if (
            event.key !== 'Tab' ||
            event.altKey ||
            event.ctrlKey ||
            event.metaKey ||
            event.defaultPrevented
          )
            return;
          // Radix's default traversal does not enter a plugin's shadow root.
          // Reuse tabbable for ordering, radio groups, visibility and shadow traversal.
          const candidates = tabbable(event.currentTarget, { getShadowRoot: true });
          const active = event.nativeEvent
            .composedPath()
            .find((node) => candidates.includes(node as HTMLElement));
          const index = candidates.indexOf(active as HTMLElement);
          const next =
            index < 0
              ? event.shiftKey
                ? candidates.length - 1
                : 0
              : (index + (event.shiftKey ? -1 : 1) + candidates.length) % candidates.length;
          event.preventDefault();
          candidates[next]?.focus();
        }}
        onCloseAutoFocus={(event) => {
          // Management uses a controlled dialog; return focus to the explicit opener.
          event.preventDefault();
          onRestoreFocus();
        }}
      >
        <DialogHeader>
          <DialogTitle>{t('pluginManager.settingsTitle', { name: plugin.name })}</DialogTitle>
          <DialogDescription>{t('pluginManager.settingsDescription')}</DialogDescription>
        </DialogHeader>
        <div className="plugin-settings-content" ref={setElement} />
        {controlPortals}
        {status === 'loading' && <p role="status">{t('pluginPanels.loading')}</p>}
        {status === 'failed' && (
          <div role="alert">
            <p>{t('pluginPanels.failed')}</p>
            <Button variant="outline" onClick={() => setRetry((value) => value + 1)}>
              {t('pluginManager.retry')}
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
