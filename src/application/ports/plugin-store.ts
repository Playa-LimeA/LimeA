import type { PluginState } from '../../shared/contracts/plugin-management.ts';
export interface PluginStore {
  getPluginState(): Promise<PluginState>;
  savePluginState(input: { expectedRevision: number; state: PluginState }): Promise<PluginState>;
}

export interface PluginTeamDirectStore {
  listTeamDirectEnabledPlugins(): Promise<string[]>;
  setPluginTeamDirectEnabled(input: { pluginId: string; enabled: boolean }): Promise<void>;
}
