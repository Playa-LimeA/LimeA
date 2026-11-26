import type { PermissionMode } from '../../shared/contracts/workspaces.ts';

export interface TeamReadDirectory {
  path: string;
  identity: string;
}

export interface TeamReadAccess {
  directory: TeamReadDirectory | null;
  mode: PermissionMode | null;
  effectiveMode: PermissionMode;
  revision: number;
}

export type TeamReadAccessUpdate = {
  characterId: string;
  revision: number;
  mode: PermissionMode | null;
};

export interface TeamReadStore {
  getTeamReadAccess(characterId: string): Promise<TeamReadAccess | null>;
  setTeamReadAccess(input: TeamReadAccessUpdate): Promise<TeamReadAccess>;
  getTeamReadRunAccess(runId: string): Promise<TeamReadAccess | null>;
  hasTeamReadResult(runId: string): Promise<boolean>;
}
