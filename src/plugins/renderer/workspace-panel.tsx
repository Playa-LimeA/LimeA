import type { PluginPromptDraft, WorkspacePanelContext } from '@limea/plugin-api/browser';
import { useCallback, useEffect, useRef } from 'react';
import type { PluginManagementApi } from '../../shared/contracts/plugin-management';
import type { PluginPanelView } from '../../shared/contracts/plugin-panels';
import type { ConversationMode } from '../../shared/conversation-modes';
import { PluginPanelSurface, type PanelContextFactory } from './panel-surface';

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
  const { pluginId } = panel;
  const createContext = useCallback<PanelContextFactory<WorkspacePanelContext>>(
    (environment) => {
      const { signal } = environment;
      const ownRunListeners = new Set<(running: boolean) => void>();
      const registered = runListeners.current;
      signal.addEventListener(
        'abort',
        () => {
          for (const listener of ownRunListeners) registered.delete(listener);
          ownRunListeners.clear();
        },
        { once: true },
      );
      return {
        ...environment,
        canvas: {
          async mount(container, options) {
            signal.throwIfAborted();
            const { mountCanvas } = await import('../../ui/default/features/canvas/canvas-editor');
            signal.throwIfAborted();
            const editor = mountCanvas(container, options);
            signal.addEventListener('abort', () => editor.destroy(), { once: true });
            return editor;
          },
        },
        get characterName() {
          return hostRef.current.characterName;
        },
        insertPrompt(prompt) {
          const host = hostRef.current;
          if (
            signal.aborted ||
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
          signal.throwIfAborted();
          const host = hostRef.current;
          const tool = host.panel.tools?.find((entry) => entry.id === toolId);
          if (host.busy || !tool || !host.onStartRun) return false;
          return host.onStartRun(tool.name, message);
        },
        onRunStateChange(listener) {
          signal.throwIfAborted();
          ownRunListeners.add(listener);
          runListeners.current.add(listener);
          listener(hostRef.current.busy);
          return () => {
            ownRunListeners.delete(listener);
            runListeners.current.delete(listener);
          };
        },
        mode,
        sessionId,
        workspaceId,
        async command(method, payload) {
          signal.throwIfAborted();
          const value = await services.pluginCommand({
            pluginId,
            method,
            ...(payload === undefined ? {} : { payload }),
          });
          signal.throwIfAborted();
          return value.result;
        },
      };
    },
    [pluginId, services, mode, sessionId, workspaceId, draftId],
  );
  return <PluginPanelSurface panel={panel} active={active} createContext={createContext} />;
}
