import type { Registration } from '../../shared/contracts/connections.ts';

export interface TeamGroupPluginGrantIdentity {
  installationId: string;
  digest: string;
  connectionId: string | null;
  generation: number | null;
  grantVersion: number | null;
}

export interface TeamGroupPluginGrant extends TeamGroupPluginGrantIdentity {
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
    grant: TeamGroupPluginGrantIdentity | null;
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
