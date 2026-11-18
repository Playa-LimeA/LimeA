import type { DatabaseSync } from 'node:sqlite';
import type { ConversationCommandMessage } from '../../shared/contracts/conversation-commands.ts';

export function conversationCommandsAvailable(db: DatabaseSync): boolean {
  return Boolean(
    db.prepare("SELECT 1 FROM sqlite_schema WHERE name='conversation_command_messages'").get(),
  );
}
/** Shared by model pagination, archive raw records, side references, memory and titles. */
export function modelMessagePredicate(db: DatabaseSync, alias = 'messages'): string {
  return conversationCommandsAvailable(db)
    ? `NOT EXISTS (SELECT 1 FROM conversation_command_messages cm WHERE cm.message_id=${alias}.message_id AND cm.model_visible=0)`
    : '1';
}
export function readConversationCommandMessage(
  db: DatabaseSync,
  messageId: string,
): ConversationCommandMessage | undefined {
  if (!conversationCommandsAvailable(db)) return undefined;
  const row = db
    .prepare('SELECT * FROM conversation_command_messages WHERE message_id=?')
    .get(messageId);
  return row
    ? {
        requestKey: String(row.request_key),
        command: row.command as ConversationCommandMessage['command'],
        modelVisible: Boolean(row.model_visible),
      }
    : undefined;
}
