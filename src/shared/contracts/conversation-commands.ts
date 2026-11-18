import { z } from 'zod';

const id = z.string().min(1).max(128);
export const conversationCommandIdSchema = z.enum(['compact', 'branch', 'side-chat']);
export type ConversationCommandId = z.infer<typeof conversationCommandIdSchema>;
export const submitConversationCommandSchema = z
  .object({
    requestKey: id,
    sourceSessionId: id,
    command: conversationCommandIdSchema,
    content: z
      .string()
      .refine(
        (value) => new TextEncoder().encode(value).length <= 1024 * 1024,
        '单条消息超过 1 MiB',
      )
      .transform((value) => (value.trim() ? value : '')),
    reasoningLevel: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/)
      .optional(),
  })
  .strict();
export type SubmitConversationCommandInput = z.infer<typeof submitConversationCommandSchema>;
export type ConversationCommandStage =
  | 'accepted'
  | 'target-prepared'
  | 'run-bound'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'interrupted';
export interface ConversationCommandReceipt extends SubmitConversationCommandInput {
  anchorMessageId: string | null;
  anchorExcerpt?: string | null;
  throughSequence: number | null;
  targetSessionId: string;
  /** 目标身份可能预先分配，只有实际创建后才允许界面打开。 */
  targetCreated: boolean;
  targetRunId: string | null;
  attempt: number;
  runRequestKey: string;
  stage: ConversationCommandStage;
  cancelRequestedAt: number | null;
  cancelReason: string | null;
  bodyDispatched: boolean;
  compactionThroughSequence: number | null;
  compactionCompleted: boolean;
  result: string | null;
  errorCode: string | null;
  createdAt: number;
  updatedAt: number;
}
export interface ConversationCommandMessage {
  requestKey: string;
  command: ConversationCommandId;
  modelVisible: boolean;
}
export interface ConversationCommandApi {
  submitConversationCommand(
    input: SubmitConversationCommandInput,
  ): Promise<ConversationCommandReceipt>;
  getConversationCommand(input: { requestKey: string }): Promise<ConversationCommandReceipt | null>;
  listConversationCommands(input: {
    sourceSessionId: string;
  }): Promise<ConversationCommandReceipt[]>;
  cancelConversationCommand(input: { requestKey: string }): Promise<ConversationCommandReceipt>;
  retryConversationCommand(input: { requestKey: string }): Promise<ConversationCommandReceipt>;
}
