import type {
  SetTeamWorkProject,
  ExternalTeamWorkSelection,
  ExternalTeamWorkDefault,
  TeamWorkDispatchInput,
  TeamWorkNotice,
  TeamWorkPending,
  TeamWorkTask,
} from '../../shared/contracts/team-work.ts';
import type { Workspace } from '../../shared/contracts/workspaces.ts';
import type { TeamReadDirectory } from './team-read-store.ts';

export interface TeamWorkStore {
  teamWorkEffectStatus(executionId: string): Promise<'completed' | null>;
  invalidTeamWorkWaits(): Promise<string[]>;
  getTeamWorkExternalSelection(runId: string): Promise<ExternalTeamWorkSelection | null>;
  findExternalTeamWorkRun(input: {
    characterId: string;
    requestKey: string;
    content: string;
    workspaceId: string;
    projectRevision: number;
    modelRef?: string;
  }): Promise<string | null>;
  getTeamWorkExternalDefault(characterId: string): Promise<ExternalTeamWorkDefault | null>;
  setTeamWorkExternalDefault(
    characterId: string,
    selection: ExternalTeamWorkDefault | null,
  ): Promise<ExternalTeamWorkDefault | null>;
  registerTeamWork(
    executionId: string,
    input: TeamWorkDispatchInput,
    model: { profileId: string | null; offeringId: string | null },
  ): Promise<TeamWorkPending>;
  listTeamWorkTasks(sessionId: string): Promise<TeamWorkTask[]>;
  getTeamWorkProject(characterId: string): Promise<Workspace | null>;
  setTeamWorkProject(
    input: SetTeamWorkProject,
    verifiedDirectory?: TeamReadDirectory | null,
  ): Promise<Workspace | null>;
  pendingTeamWork(): Promise<TeamWorkPending[]>;
  failTeamWork(taskId: string, reason: string): Promise<void>;
  teamWorkForRun(runId: string): Promise<TeamWorkPending | null>;
  enqueueTeamWorkNotices(): Promise<string[]>;
  getTeamWorkNotice(inputId: string, sessionId: string): Promise<TeamWorkNotice | null>;
}
export type SyncTeamWorkStore = {
  [K in keyof TeamWorkStore]: (
    ...args: Parameters<TeamWorkStore[K]>
  ) => Awaited<ReturnType<TeamWorkStore[K]>>;
};
