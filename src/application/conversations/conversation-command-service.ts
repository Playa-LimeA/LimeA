import { z } from 'zod';
import {
  submitConversationCommandSchema,
  type ConversationCommandReceipt,
  type SubmitConversationCommandInput,
} from '../../shared/contracts/conversation-commands.ts';
import type { UserProfile } from '../../shared/contracts/user-profile.ts';
import type { ConversationStore } from '../ports/conversation-store.ts';
import type { ChatModelConnection, createChatService } from './chat-service.ts';
import { ChatServiceError } from './errors.ts';

const requestSchema = z.object({ requestKey: z.string().min(1).max(128) }).strict();
const sourceSchema = z.object({ sourceSessionId: z.string().min(1).max(128) }).strict();
const terminal = (receipt: ConversationCommandReceipt) =>
  ['completed', 'failed', 'cancelled', 'interrupted'].includes(receipt.stage);

/** 三个会话操作的业务路由；目标身份和执行事实均由仓储事务负责。 */
export function createConversationCommandService(options: {
  conversations: ConversationStore;
  chat: Pick<ReturnType<typeof createChatService>, 'startRun' | 'cancelRun'>;
}) {
  const { conversations, chat } = options;
  const requireModel = (
    receipt: Pick<ConversationCommandReceipt, 'command' | 'content'>,
    connection: ChatModelConnection | undefined,
  ) => {
    if ((receipt.command === 'compact' || receipt.content) && !connection)
      throw new ChatServiceError('model-not-configured', '请先配置本次对话使用的模型');
  };
  const get = async (requestKey: string) => {
    const receipt = await conversations.getConversationCommand(requestKey);
    if (!receipt) throw new ChatServiceError('conversation-command-missing', '会话命令不存在');
    return receipt;
  };
  const execute = async (
    initial: ConversationCommandReceipt,
    connection: ChatModelConnection | undefined,
    userProfile: UserProfile | undefined,
  ): Promise<ConversationCommandReceipt> => {
    if (terminal(initial) || initial.bodyDispatched || initial.targetRunId) return initial;
    const attempt = { requestKey: initial.requestKey, attempt: initial.attempt };
    try {
      const receipt = await conversations.prepareConversationCommandTarget(attempt);
      if (terminal(receipt) || receipt.cancelRequestedAt !== null) return receipt;
      if (receipt.command !== 'compact' && !receipt.content)
        return conversations.completeConversationCommand(attempt);
      await chat.startRun(
        {
          sessionId: receipt.targetSessionId,
          requestKey: receipt.runRequestKey,
          content: receipt.content,
          ...(receipt.reasoningLevel ? { reasoningLevel: receipt.reasoningLevel } : {}),
        },
        connection!,
        userProfile,
        {
          conversationCommand: attempt,
          ...(receipt.command === 'side-chat'
            ? {
                sideChat: {
                  parentSessionId: receipt.sourceSessionId,
                  focusMessageId: receipt.anchorMessageId,
                  throughSequence: receipt.throughSequence!,
                },
              }
            : {}),
        },
      );
      return get(receipt.requestKey);
    } catch (error) {
      // 准入回包丢失不能当作未发送。只在持久记录证明尚未绑定运行时收尾。
      const receipt = await get(initial.requestKey);
      if (receipt.targetRunId || receipt.bodyDispatched || terminal(receipt)) return receipt;
      return conversations.failConversationCommand({
        ...attempt,
        status: 'failed',
        errorCode:
          error instanceof Error && 'code' in error && typeof error.code === 'string'
            ? error.code
            : 'conversation-command-failed',
      });
    }
  };
  return {
    async submit(
      value: SubmitConversationCommandInput,
      connection?: ChatModelConnection,
      userProfile?: UserProfile,
    ) {
      const input = submitConversationCommandSchema.parse(value);
      if (await conversations.getConversationCommand(input.requestKey))
        return conversations.acceptConversationCommand(input);
      requireModel(input, connection);
      const receipt = await conversations.acceptConversationCommand(input);
      return execute(receipt, connection, userProfile);
    },
    get(value: { requestKey: string }) {
      return conversations.getConversationCommand(requestSchema.parse(value).requestKey);
    },
    list(value: { sourceSessionId: string }) {
      return conversations.listConversationCommands(sourceSchema.parse(value).sourceSessionId);
    },
    async cancel(value: { requestKey: string }) {
      const receipt = await conversations.cancelConversationCommand(requestSchema.parse(value));
      if (receipt.targetRunId && receipt.cancelRequestedAt !== null) {
        try {
          await chat.cancelRun(receipt.targetRunId);
        } catch (error) {
          // 取消事实已持久保存，尚未建立活跃句柄的运行会在前置阶段消费它。
          if (!(error instanceof ChatServiceError) || error.code !== 'run-not-active') throw error;
        }
      }
      return get(receipt.requestKey);
    },
    async retry(
      value: { requestKey: string },
      connection?: ChatModelConnection,
      userProfile?: UserProfile,
    ) {
      const current = await get(requestSchema.parse(value).requestKey);
      if (current.bodyDispatched || current.stage === 'completed') return current;
      requireModel(current, connection);
      const receipt = await conversations.retryConversationCommand(current.requestKey);
      return execute(receipt, connection, userProfile);
    },
  };
}

export type ConversationCommandService = ReturnType<typeof createConversationCommandService>;
