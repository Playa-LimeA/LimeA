import type { Registration } from '../../shared/contracts/connections.ts';
import type { ConnectionGrantIdentity } from './plugin-store.ts';

export interface TeamGroupPluginGrant extends ConnectionGrantIdentity {
  roomId: string;
  pluginId: string;
  toolName: string;
  grantId: string;
}

export interface TeamGroupPluginStore {
  listTeamGroupPluginGrants(roomId: string): Promise<TeamGroupPluginGrant[]>;
  setTeamGroupPluginGrant(input: {
    roomId: string;
    toolName: string;
    grant: ConnectionGrantIdentity | null;
  }): Promise<void>;
  listTeamGroupRunPluginGrants(runId: string): Promise<TeamGroupPluginGrant[]>;
  bindTeamGroupPluginExecution(input: {
    runId: string;
    executionId: string;
    toolName: string;
    grantId: string;
  }): Promise<boolean>;
  isTeamGroupPluginExecutionActive(
    executionId: string,
    registration?: Registration,
  ): Promise<boolean>;
}
