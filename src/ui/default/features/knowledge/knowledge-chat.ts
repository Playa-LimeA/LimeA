import type { ActiveConversationMode } from '../../../../shared/conversation-modes';
import type { MessageInputContext } from '../../../../shared/contracts/message-input-context';

export interface KnowledgeChatRequest {
  context: MessageInputContext;
  content: string;
  sessionId?: string;
  mode?: ActiveConversationMode;
}
