import type {
  PluginPromptDraft,
  WorkspacePanelCharacter,
  WorkspacePanelContext,
} from '@limea/plugin-api/browser';
import { useCallback, useEffect, useRef } from 'react';
import type { JsonValue } from '../../shared/contracts/json';
import type { PluginManagementApi } from '../../shared/contracts/plugin-management';
import type { PluginPanelView } from '../../shared/contracts/plugin-panels';
import type { ConversationMode } from '../../shared/conversation-modes';
import { windowAccess } from './open-window';
import { PluginPanelSurface, type PanelContextFactory } from './panel-surface';
import {
  extractTownResidentIds,
  projectTownDirectoryAvatars,
  projectTownEventAvatars,
  projectTownResidentAvatars,
  townDirectoryRosterLookup,
} from './town-avatar-projection';

function isJsonObject(value: JsonValue | undefined): value is Record<string, JsonValue> {
  return value != null && typeof value === 'object' && !Array.isArray(value);
}

export function PluginWorkspacePanel({
  panel,
  busy = false,
  characterName = null,
  characterAvatar,
  characterId,
  townResidentAvatars,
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
  characterAvatar?: string | null;
  characterId?: string | null;
  townResidentAvatars?: ReadonlyMap<string, string>;
  onStartRun?: (toolName: string, message: string) => Promise<boolean>;
  panel: PluginPanelView;
  services: PluginManagementApi;
  mode: ConversationMode;
  sessionId: string | null;
  workspaceId: string | null;
  active: boolean;
}) {
  const runListeners = useRef(new Set<(running: boolean) => void>());
  const characterListeners = useRef(new Set<() => void>());
  const readsCharacterAvatar = characterAvatar !== undefined;
  const { pluginId, id: panelId, resourceBase } = panel;
  const readsTownResidentAvatars =
    townResidentAvatars !== undefined &&
    mode === 'chat' &&
    pluginId === 'chat.town' &&
    panelId === 'chat.town.map';
  const hostRef = useRef({
    busy,
    characterName,
    characterAvatar,
    characterId,
    townResidentAvatars,
    onStartRun,
    panel,
    active,
    draftId,
    onInsertPrompt,
  });
  hostRef.current = {
    busy,
    characterName,
    characterAvatar,
    characterId,
    townResidentAvatars,
    onStartRun,
    panel,
    active,
    draftId,
    onInsertPrompt,
  };
  useEffect(() => {
    for (const listener of runListeners.current) {
      try {
        listener(busy);
      } catch (error) {
        console.warn('插件运行状态通知失败', error);
      }
    }
  }, [busy]);
  useEffect(() => {
    for (const emit of characterListeners.current) {
      try {
        emit();
      } catch (error) {
        console.warn('插件角色头像通知失败', error);
      }
    }
  }, [characterName, characterAvatar]);
  const createContext = useCallback<PanelContextFactory<WorkspacePanelContext>>(
    (environment, visible) => {
      const { signal } = environment;
      let visibilityRevision = 0;
      if (readsTownResidentAvatars) {
        environment.onVisibilityChange(() => {
          visibilityRevision++;
        });
      }
      function townAvatarSource() {
        const host = hostRef.current;
        if (
          !host.active ||
          !visible() ||
          host.characterId !== characterId ||
          host.panel.pluginId !== pluginId ||
          host.panel.id !== panelId ||
          host.panel.resourceBase !== resourceBase
        )
          return undefined;
        return host.townResidentAvatars;
      }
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
        ...windowAccess(
          services,
          pluginId,
          hostRef.current.panel.windows,
          environment.language,
          visible,
        ),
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
        ...(readsCharacterAvatar && {
          onCharacterChange(listener: (character: WorkspacePanelCharacter) => void) {
            signal.throwIfAborted();
            let last: WorkspacePanelCharacter | undefined;
            const emit = () => {
              const {
                characterName: name,
                characterAvatar: avatar,
                characterId: currentId,
              } = hostRef.current;
              // The visibility callback can run before the old mount's effect cleanup.
              if (!visible() || avatar === undefined || currentId !== characterId) return;
              if (last && last.name === name && last.avatar === avatar) return;
              last = { name, avatar };
              listener({ name, avatar, ...(characterId !== undefined ? { characterId } : {}) });
            };
            const registered = characterListeners.current;
            const remove = () => {
              registered.delete(emit);
            };
            registered.add(emit);
            signal.addEventListener('abort', remove, { once: true });
            const unsubscribe = environment.onVisibilityChange((shown) => {
              if (shown) emit();
              else last = undefined;
            });
            return () => {
              unsubscribe();
              signal.removeEventListener('abort', remove);
              remove();
            };
          },
        }),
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
          const requestVisibility = visibilityRevision;
          const readsOccupantAvatars =
            readsTownResidentAvatars &&
            method === 'read-town-window' &&
            characterId !== undefined &&
            isJsonObject(payload) &&
            payload.characterId === characterId &&
            townAvatarSource() !== undefined;
          const readsEventAvatars =
            readsTownResidentAvatars &&
            method === 'read-town-events' &&
            townAvatarSource() !== undefined;
          const readsDirectoryAvatars =
            readsTownResidentAvatars &&
            method === 'read-town-resident-directory' &&
            characterId !== undefined &&
            isJsonObject(payload) &&
            payload.characterId === characterId &&
            townAvatarSource() !== undefined;
          const value = await services.pluginCommand({
            pluginId,
            method,
            ...(payload === undefined ? {} : { payload }),
          });
          signal.throwIfAborted();
          if (readsOccupantAvatars && requestVisibility === visibilityRevision) {
            const avatars = townAvatarSource();
            if (avatars) return projectTownResidentAvatars(value.result, avatars, characterId);
          }
          if (
            (readsEventAvatars || readsDirectoryAvatars) &&
            requestVisibility === visibilityRevision
          ) {
            const avatars = townAvatarSource();
            if (avatars) {
              const lookup = readsDirectoryAvatars
                ? townDirectoryRosterLookup(value.result)
                : undefined;
              if (readsDirectoryAvatars && !lookup) return value.result;
              const roster = await services
                .pluginCommand({
                  pluginId,
                  method: 'list-town-residents',
                  ...(lookup ? { payload: lookup } : {}),
                })
                .catch(() => null);
              signal.throwIfAborted();
              const refreshedAvatars =
                requestVisibility === visibilityRevision ? townAvatarSource() : undefined;
              if (roster && refreshedAvatars) {
                const residentIds = extractTownResidentIds(roster.result);
                if (readsDirectoryAvatars)
                  return projectTownDirectoryAvatars(value.result, refreshedAvatars, residentIds);
                return projectTownEventAvatars(
                  value.result,
                  refreshedAvatars,
                  residentIds,
                  characterId ?? null,
                  hostRef.current.characterAvatar ?? null,
                );
              }
            }
          }
          return value.result;
        },
      };
    },
    [
      pluginId,
      panelId,
      resourceBase,
      services,
      mode,
      sessionId,
      workspaceId,
      draftId,
      panel.windows?.activationId,
      readsCharacterAvatar,
      readsTownResidentAvatars,
      characterId,
    ],
  );
  return <PluginPanelSurface panel={panel} active={active} createContext={createContext} />;
}
