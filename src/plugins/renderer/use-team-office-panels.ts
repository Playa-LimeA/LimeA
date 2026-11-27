import { useEffect, useState } from 'react';
import semver from 'semver';
import type { PluginManagementApi } from '../../shared/contracts/plugin-management';
import type { PluginPanelView } from '../../shared/contracts/plugin-panels';
import { subscribePluginsChanged } from './plugin-events';

export interface TeamOfficePanelView extends PluginPanelView {
  verified: boolean;
  readsSelfAvatar: boolean;
  inlineToolbar: boolean;
}

/** The Team workspace owns its sidebar independently of ordinary plugin tabs. */
export function useTeamOfficePanels(
  services: Pick<PluginManagementApi, 'getPluginSettings'>,
  active: boolean,
) {
  const [panels, setPanels] = useState<TeamOfficePanelView[]>([]);
  useEffect(() => {
    if (!active) {
      setPanels([]);
      return;
    }
    let request = 0;
    const refresh = async () => {
      const generation = ++request;
      try {
        const state = await services.getPluginSettings();
        if (request !== generation) return;
        setPanels(
          state.plugins.flatMap((plugin) =>
            plugin.enabled && plugin.status === 'active'
              ? (plugin.panels
                  ?.filter(
                    (panel) => panel.placement === 'teamOffice' && panel.modes.includes('group'),
                  )
                  .map((panel) => {
                    const standardOffice =
                      plugin.id === 'team.office' && panel.id === 'team.office.floor';
                    return {
                      ...panel,
                      verified: true,
                      readsSelfAvatar:
                        standardOffice && (plugin.permissions?.includes('profile:avatar') ?? false),
                      inlineToolbar: standardOffice && semver.satisfies(plugin.version, '>=0.4.4'),
                    };
                  }) ?? [])
              : [],
          ),
        );
      } catch {
        if (request === generation) setPanels([]);
      }
    };
    const unsubscribe = subscribePluginsChanged((pluginId) => {
      // Revoke the changed installation immediately. During an unscoped refresh, keep the
      // floor mounted but suspend team data and navigation until the host confirms its digest.
      setPanels((current) =>
        pluginId
          ? current.filter((panel) => panel.pluginId !== pluginId)
          : current.map((panel) => ({ ...panel, verified: false })),
      );
      void refresh();
    });
    const onFocus = () => void refresh();
    window.addEventListener('focus', onFocus);
    void refresh();
    return () => {
      request++;
      window.removeEventListener('focus', onFocus);
      unsubscribe();
    };
  }, [active, services]);
  return active ? panels : [];
}
