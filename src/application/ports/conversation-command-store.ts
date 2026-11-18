import type {
  ConversationCommandReceipt,
  SubmitConversationCommandInput,
} from '../../shared/contracts/conversation-commands.ts';

export interface ConversationCommandAttempt {
  requestKey: string;
  attempt: number;
}
export interface ConversationCommandStore {
  acceptConversationCommand(
    input: SubmitConversationCommandInput,
  ): Promise<ConversationCommandReceipt>;
  prepareConversationCommandTarget(
    input: ConversationCommandAttempt,
  ): Promise<ConversationCommandReceipt>;
  getConversationCommand(requestKey: string): Promise<ConversationCommandReceipt | null>;
  listConversationCommands(sourceSessionId: string): Promise<ConversationCommandReceipt[]>;
  retryConversationCommand(requestKey: string): Promise<ConversationCommandReceipt>;
  cancelConversationCommand(input: {
    requestKey: string;
    reason?: string;
  }): Promise<ConversationCommandReceipt>;
  failConversationCommand(
    input: ConversationCommandAttempt & { status: 'failed' | 'interrupted'; errorCode: string },
  ): Promise<ConversationCommandReceipt>;
  completeConversationCommand(
    input: ConversationCommandAttempt & { result?: string },
  ): Promise<ConversationCommandReceipt>;
  setConversationCommandCompaction(
    input: ConversationCommandAttempt & { throughSequence?: number; completed?: boolean },
  ): Promise<ConversationCommandReceipt>;
  dispatchConversationCommandBody(
    input: ConversationCommandAttempt & { runId: string },
  ): Promise<ConversationCommandReceipt>;
  recoverConversationCommands(): Promise<number>;
}
