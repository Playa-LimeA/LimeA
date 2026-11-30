import { useEffect, useState } from 'react';
import type { PluginManagementApi } from '../../../../shared/contracts/plugin-management';
import type { PluginPanelView } from '../../../../shared/contracts/plugin-panels';
import { panelAvailableInMode, type ConversationMode } from '../../../../shared/conversation-modes';
import { subscribePluginsChanged } from '../../../../plugins/renderer/plugin-events';

type PluginTabPanel = PluginPanelView & {
  readsCharacterAvatar: boolean;
  readsCharacterTownState: boolean;
  readsTownResidentAvatars: boolean;
};

/**
 * 当前模式可用的插件独立标签。插件启停、更新或移除时重新读取；
 * 宿主只投影已启用且可加载的插件面板，读取失败时保留上一次结果。
 */
export function usePluginTabPanels(
  services: Pick<PluginManagementApi, 'getPluginSettings'>,
  mode: ConversationMode,
): PluginTabPanel[] {
  const [panels, setPanels] = useState<PluginTabPanel[]>([]);
  useEffect(() => {
    let disposed = false,
      request = 0;
    const refresh = () => {
      const id = ++request;
      void services
        .getPluginSettings()
        .then((value) => {
          if (disposed || id !== request) return;
          setPanels(
            value.plugins
              .flatMap((plugin) =>
                (plugin.panels ?? []).map((panel) => {
                  const readsCharacterAvatar =
                    mode === 'chat' &&
                    panel.id === 'chat.town.map' &&
                    plugin.id === 'chat.town' &&
                    plugin.enabled &&
                    plugin.status === 'active' &&
                    (plugin.permissions?.includes('character:avatar') ?? false);
                  const readsCharacterTownState =
                    readsCharacterAvatar &&
                    (plugin.permissions?.includes('character:town-state') ?? false);
                  return {
                    ...panel,
                    readsCharacterAvatar,
                    readsCharacterTownState,
                    readsTownResidentAvatars:
                      readsCharacterTownState &&
                      (plugin.permissions?.includes('character:town-residents') ?? false) &&
                      (plugin.permissions?.includes('character:town-resident-avatars') ?? false),
                  };
                }),
              )
              .filter((panel) => panel.placement === 'tab' && panelAvailableInMode(panel, mode)),
          );
        })
        .catch(() => {});
    };
    const unsubscribe = subscribePluginsChanged((pluginId) => {
      if (!pluginId || pluginId === 'chat.town') {
        setPanels((current) =>
          current.map((panel) =>
            panel.readsCharacterAvatar
              ? {
                  ...panel,
                  readsCharacterAvatar: false,
                  readsCharacterTownState: false,
                  readsTownResidentAvatars: false,
                }
              : panel,
          ),
        );
      }
      refresh();
    });
    refresh();
    return () => {
      disposed = true;
      unsubscribe();
    };
  }, [services, mode]);
  return panels;
}

export function pluginPanelIconUrl(panel: PluginPanelView): string | null {
  if (!panel.icon) return null;
  try {
    return new URL(panel.icon, panel.resourceBase).href;
  } catch {
    return null;
  }
}
