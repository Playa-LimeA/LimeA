import { fail } from './errors.ts';
import type { KnowledgeTask } from '../../shared/contracts/knowledge.ts';
import type { DatabaseSync } from 'node:sqlite';
import {
  messageInputContextSchema,
  type MessageInputContext,
} from '../../shared/contracts/message-input-context.ts';

export function createMessageInputContexts(db: DatabaseSync) {
  const available = Boolean(
    db
      .prepare("SELECT 1 FROM sqlite_schema WHERE name='message_input_contexts' AND type='table'")
      .get(),
  );
  return {
    available,
    read(messageId: string): MessageInputContext | undefined {
      if (!available) return undefined;
      const row = db
        .prepare('SELECT payload FROM message_input_contexts WHERE message_id=?')
        .get(messageId);
      return row ? messageInputContextSchema.parse(JSON.parse(String(row['payload']))) : undefined;
    },
    write(messageId: string, context: MessageInputContext, sessionId: string) {
      // 与新消息在同一事务内核对。已受理请求在 beginRun 中先返回原回执，目标后续变化不会重放或破坏幂等。
      const base = db
        .prepare('SELECT status FROM knowledge_bases WHERE base_id=?')
        .get(context.baseId);
      if (!base || base['status'] !== 'active')
        fail('knowledge-target-unavailable', '知识库已停用或不存在');
      if (context.action === 'continue') {
        const row = db
          .prepare('SELECT payload FROM knowledge_tasks WHERE task_id=?')
          .get(context.taskId);
        const task = row ? (JSON.parse(String(row['payload'])) as KnowledgeTask) : null;
        if (
          !task ||
          task.baseId !== context.baseId ||
          task.sessionId !== sessionId ||
          ['completed', 'partial', 'cancelled'].includes(task.status)
        )
          fail('knowledge-task-unavailable', '任务无法在当前会话继续');
      }
      db.prepare('INSERT INTO message_input_contexts(message_id,payload) VALUES (?,?)').run(
        messageId,
        JSON.stringify(messageInputContextSchema.parse(context)),
      );
    },
  };
}
