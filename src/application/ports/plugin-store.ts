import type { PluginState } from '../../shared/contracts/plugin-management.ts';
export interface PluginStore {
  getPluginState(): Promise<PluginState>;
  savePluginState(input: { expectedRevision: number; state: PluginState }): Promise<PluginState>;
}
