import type { PluginState } from '../../shared/contracts/plugin-management.ts';
import { pluginId } from '../../shared/contracts/plugin-common.ts';
import { connectionRunBindingSchema } from './connection-store.ts';

export interface PluginStore {
  getPluginState(): Promise<PluginState>;
  savePluginState(input: { expectedRevision: number; state: PluginState }): Promise<PluginState>;
}

export type ConnectionGrantIdentity = Pick<
  import('./connection-store.ts').ConnectionRunBinding,
  'installationId' | 'digest' | 'connectionId' | 'generation' | 'grantVersion'
>;

export type PluginTeamDirectGrant = ConnectionGrantIdentity & { pluginId: string };

export const pluginTeamDirectGrantSchema = connectionRunBindingSchema
  .pick({
    installationId: true,
    digest: true,
    connectionId: true,
    generation: true,
    grantVersion: true,
  })
  .extend({ pluginId });

export interface PluginTeamDirectStore {
  listPluginTeamDirectGrants(): Promise<PluginTeamDirectGrant[]>;
  setPluginTeamDirectGrant(input: {
    pluginId: string;
    grant: ConnectionGrantIdentity | null;
  }): Promise<void>;
}
