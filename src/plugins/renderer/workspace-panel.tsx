import type { PluginPromptDraft } from '@limea/plugin-api/browser';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { WorkspacePanelModule } from '@limea/plugin-api/browser';
import type { PluginManagementApi } from '../../shared/contracts/plugin-management';
import type { PluginPanelView } from '../../shared/contracts/plugin-panels';
import type { ConversationMode } from '../../shared/conversation-modes';
import { Button } from '../../ui/default/components/ui/button';

export function PluginWorkspacePanel({
  panel,
  busy = false,
  characterName = null,
  onStartRun,
  draftId,
  onInsertPrompt,
  services,
  mode,
  sessionId,
  workspaceId,
  active,
}: {
  draftId?: string | undefined;
  onInsertPrompt?: ((prompt: PluginPromptDraft, draftId: string) => boolean) | undefined;
  busy?: boolean;
  characterName?: string | null;
  onStartRun?: (toolName: string, message: string) => Promise<boolean>;
  panel: PluginPanelView;
  services: PluginManagementApi;
  mode: ConversationMode;
  sessionId: string | null;
  workspaceId: string | null;
  active: boolean;
}) {
  const runListeners = useRef(new Set<(running: boolean) => void>());
  const hostRef = useRef({
    busy,
    characterName,
    onStartRun,
    panel,
    active,
    draftId,
    onInsertPrompt,
  });
  hostRef.current = { busy, characterName, onStartRun, panel, active, draftId, onInsertPrompt };
  useEffect(() => {
    for (const listener of runListeners.current) {
      try {
        listener(busy);
      } catch (error) {
        console.warn('插件运行状态通知失败', error);
      }
    }
  }, [busy]);
  const { t, i18n } = useTranslation('shell');
  const container = useRef<HTMLDivElement>(null);
  const visible = useRef(active);
  const listeners = useRef(new Set<(value: boolean) => void>());
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [revision, setRevision] = useState(0);
  const { resourceBase, entry, pluginId } = panel;
  const language = i18n.resolvedLanguage ?? i18n.language;

  useEffect(() => {
    visible.current = active;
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

  useEffect(() => {
    const element = container.current;
    if (!element) return;
    // 复用语音插件的样式隔离方式；可信插件仍运行在应用渲染进程中。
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
    const ownListeners = new Set<(value: boolean) => void>();
    const ownRunListeners = new Set<(value: boolean) => void>();
    let cleanup: (() => void) | undefined;
    setStatus('loading');
    void (async () => {
      const module = (await import(
        /* @vite-ignore */ new URL(entry, resourceBase).href
      )) as Partial<WorkspacePanelModule>;
      if (controller.signal.aborted) return;
      if (typeof module.mount !== 'function') throw new Error('插件面板缺少 mount 入口');
      const result = await module.mount(content, {
        canvas: {
          async mount(container, options) {
            controller.signal.throwIfAborted();
            const { mountCanvas } = await import('../../ui/default/features/canvas/canvas-editor');
            controller.signal.throwIfAborted();
            const editor = mountCanvas(container, options);
            controller.signal.addEventListener('abort', () => editor.destroy(), { once: true });
            return editor;
          },
        },
        get characterName() {
          return hostRef.current.characterName;
        },
        insertPrompt(prompt) {
          const host = hostRef.current;
          if (
            controller.signal.aborted ||
            !host.active ||
            host.busy ||
            !draftId ||
            host.draftId !== draftId ||
            document.visibilityState === 'hidden'
          )
            return false;
          return host.onInsertPrompt?.(prompt, draftId) ?? false;
        },
        async startRun(toolId, message) {
          controller.signal.throwIfAborted();
          const host = hostRef.current;
          const tool = host.panel.tools?.find((entry) => entry.id === toolId);
          if (host.busy || !tool || !host.onStartRun) return false;
          return host.onStartRun(tool.name, message);
        },
        onRunStateChange(listener) {
          controller.signal.throwIfAborted();
          ownRunListeners.add(listener);
          runListeners.current.add(listener);
          listener(hostRef.current.busy);
          return () => {
            ownRunListeners.delete(listener);
            runListeners.current.delete(listener);
          };
        },
        language,
        mode,
        sessionId,
        workspaceId,
        resourceBase,
        signal: controller.signal,
        onVisibilityChange(listener) {
          controller.signal.throwIfAborted();
          ownListeners.add(listener);
          listeners.current.add(listener);
          listener(visible.current && document.visibilityState !== 'hidden');
          return () => {
            ownListeners.delete(listener);
            listeners.current.delete(listener);
          };
        },
        async command(method, payload) {
          controller.signal.throwIfAborted();
          const value = await services.pluginCommand({
            pluginId,
            method,
            ...(payload === undefined ? {} : { payload }),
          });
          controller.signal.throwIfAborted();
          return value.result;
        },
      });
      if (controller.signal.aborted) {
        if (typeof result === 'function') result();
        return;
      }
      if (typeof result === 'function') cleanup = result;
      setStatus('ready');
    })().catch((error: unknown) => {
      if (!controller.signal.aborted) {
        console.warn('插件面板装载失败', error);
        controller.abort();
        for (const listener of ownRunListeners) runListeners.current.delete(listener);
        ownRunListeners.clear();
        for (const listener of ownListeners) listeners.current.delete(listener);
        ownListeners.clear();
        shadow.replaceChildren();
        setStatus('failed');
      }
    });
    const registered = listeners.current;
    const registeredRun = runListeners.current;
    return () => {
      for (const listener of ownRunListeners) registeredRun.delete(listener);
      ownRunListeners.clear();
      for (const listener of ownListeners) {
        try {
          listener(false);
        } catch {
          /* 继续清理其他插件资源。 */
        }
        registered.delete(listener);
      }
      ownListeners.clear();
      controller.abort();
      try {
        cleanup?.();
      } catch (error) {
        console.warn('插件面板清理失败', error);
      }
      shadow.replaceChildren();
    };
  }, [
    resourceBase,
    entry,
    pluginId,
    services,
    mode,
    sessionId,
    workspaceId,
    language,
    revision,
    draftId,
  ]);

  return (
    <div className="plugin-workspace-view">
      <div className="plugin-workspace-surface" ref={container} />
      {status !== 'ready' && (
        <div className="plugin-workspace-status" role={status === 'failed' ? 'alert' : 'status'}>
          <p>{t(status === 'failed' ? 'pluginPanels.failed' : 'pluginPanels.loading')}</p>
          {status === 'failed' && (
            <Button variant="outline" onClick={() => setRevision((v) => v + 1)}>
              {t('pluginPanels.retry')}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
