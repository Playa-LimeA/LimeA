import type {
  TeamRoster,
  TeamRosterRequest,
  TeamLetter,
  TeamLetterInput,
} from '../../shared/contracts/team-messaging.ts';

export interface TeamMessagingStore {
  getTeamAssistantMemberId(): Promise<string | null>;
  getTeamOfficeSnapshot(): Promise<
    import('../../shared/contracts/team-office.ts').TeamOfficeSnapshot
  >;
  queueTeamReplies(sessionId?: string): Promise<{ senderId: string; recipientId: string }[]>;
  teamLetterStatus(executionId: string): Promise<'completed' | null>;
  resumeTeamNoticeQueues(reason: 'startup' | 'model-available'): Promise<string[]>;
  teamRoster(input: TeamRosterRequest): Promise<TeamRoster>;
  listTeamLetters(characterId: string): Promise<TeamLetter[]>;
  listTeamMembers(sessionId: string): Promise<{ id: string; name: string }[]>;
  deliverTeamLetter(executionId: string, input: TeamLetterInput): Promise<TeamLetter>;
  teamAddressBook(
    sessionId: string,
  ): Promise<{ members: { id: string; name: string }[]; received: TeamLetter[] }>;
}
export type SyncTeamMessagingStore = {
  [K in keyof TeamMessagingStore]: (
    ...args: Parameters<TeamMessagingStore[K]>
  ) => Awaited<ReturnType<TeamMessagingStore[K]>>;
};
