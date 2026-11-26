import type {
  SetTeamWorkProject,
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
