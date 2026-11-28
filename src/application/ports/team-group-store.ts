import type {
  TeamGroupRequest,
  TeamGroupResult,
  TeamGroupRunRef,
} from '../../shared/contracts/team-group.ts';

export interface TeamGroupContextLine {
  speaker?: string;
  text: string;
}

export interface TeamGroupRun extends TeamGroupRunRef {
  roomId: string;
  batchId: string;
  sessionId: string;
}

export interface TeamGroupClaim extends TeamGroupRun {
  requestKey: string;
  characterId: string;
  content: string;
  context: TeamGroupContextLine[];
  reference?: TeamGroupContextLine;
}

export interface TeamGroupStore {
  teamGroupCommand(
    command: TeamGroupRequest,
    onlyExisting?: true,
  ): Promise<{
    result: TeamGroupResult;
    cancelRunIds: string[];
    changedRoomIds: string[];
  }>;
  claimTeamGroupReply(roomId: string): Promise<TeamGroupClaim | null>;
  failTeamGroupReply(input: TeamGroupRunRef & { errorCode: string }): Promise<boolean>;
  canStartTeamGroupReply(input: TeamGroupRunRef): Promise<boolean>;
  recoverTeamGroupReplies(): Promise<void>;
  teamGroupRun(runId: string): Promise<TeamGroupRun | null>;
  isTeamGroupSession(sessionId: string): Promise<boolean>;
  markTeamGroupRunUnconfirmed(runId: string): Promise<boolean>;
  listRevokedTeamGroupRuns(): Promise<string[]>;
  listTeamGroupRoomsForCharacter(characterId: string): Promise<string[]>;
}

export type SyncTeamGroupStore = {
  [K in keyof TeamGroupStore]: (
    ...args: Parameters<TeamGroupStore[K]>
  ) => Awaited<ReturnType<TeamGroupStore[K]>>;
};
