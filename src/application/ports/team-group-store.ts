import type {
  TeamGroupRequest,
  TeamGroupResult,
  TeamGroupRunRef,
} from '../../shared/contracts/team-group.ts';

export interface TeamGroupContextTool {
  tool: string;
  title?: string;
  shortTitle?: string;
  status: TeamGroupToolFact['status'];
  count: number;
}

export interface TeamGroupContextLine {
  speaker?: string;
  text: string;
  tools?: TeamGroupContextTool[];
  replyFailed?: true;
}

export interface TeamGroupToolFact {
  memberId: string;
  speaker: string;
  tool: string;
  title?: string;
  shortTitle?: string;
  status:
    | 'call-succeeded'
    | 'call-failed'
    | 'call-cancelled'
    | 'outcome-unknown'
    | 'schedule-created'
    | 'write-confirmed';
  count: number;
}

export interface TeamGroupToolSummary {
  facts: TeamGroupToolFact[];
  omitted: number;
}

export interface TeamGroupRun extends TeamGroupRunRef {
  roomId: string;
  batchId: string;
  sessionId: string;
}

export interface TeamGroupClaim extends TeamGroupRun {
  pluginToolsAllowed?: true;
  textOnlyRetry?: true;
  earlierTools?: TeamGroupToolSummary;
  previousAttemptTools?: TeamGroupToolSummary;
  scheduleMembers?: { id: string; name: string }[];
  scheduleAnchorAt?: number;
  requestKey: string;
  characterId: string;
  content: string;
  guidance?: string[];
  context: TeamGroupContextLine[];
  reference?: TeamGroupContextLine;
}

export interface TeamGroupRoutingRef {
  roomId: string;
  batchId: string;
  generation: number;
}

export interface TeamGroupRouting extends TeamGroupRoutingRef {
  candidates: { id: string; name: string }[];
  fallbackMemberId?: string;
  content: string;
  context: TeamGroupContextLine[];
  fallbackOnly: boolean;
}

export type TeamGroupRoutingChoice =
  { kind: 'member'; memberId: string } | { kind: 'everyone' } | { kind: 'fallback' };

export interface TeamGroupStore {
  teamGroupCommand(
    command: TeamGroupRequest,
    onlyExisting?: true,
  ): Promise<{
    result: TeamGroupResult;
    cancelRunIds: string[];
    changedRoomIds: string[];
  }>;
  readTeamGroupRouting(roomId: string): Promise<TeamGroupRouting | null>;
  claimTeamGroupRouting(input: TeamGroupRoutingRef): Promise<boolean>;
  resolveTeamGroupRouting(
    input: TeamGroupRoutingRef & { choice: TeamGroupRoutingChoice },
  ): Promise<boolean>;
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
