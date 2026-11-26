import type {
  TeamSkillBinding,
  TeamSkillInstallResult,
} from '../../shared/contracts/team-skills.ts';

export interface TeamSkillStore {
  isTeamSkillMember(characterId: string): Promise<boolean>;
  getTeamSkillRun(
    runId: string,
  ): Promise<{ characterId: string; installRequest: string | null } | null>;
  listTeamSkillBindings(characterId: string): Promise<TeamSkillBinding[]>;
  executeTeamSkillInstall(
    input: { executionId: string } & TeamSkillBinding,
  ): Promise<TeamSkillInstallResult>;
  bindConfirmedTeamSkill(
    input: { characterId: string } & TeamSkillBinding,
  ): Promise<TeamSkillInstallResult['status']>;
  removeTeamSkillBinding(input: { characterId: string; name: string }): Promise<void>;
}

export type SyncTeamSkillStore = {
  [K in keyof TeamSkillStore]: (
    ...args: Parameters<TeamSkillStore[K]>
  ) => Awaited<ReturnType<TeamSkillStore[K]>>;
};
