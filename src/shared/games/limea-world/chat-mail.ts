import { z } from 'zod';
import type { StaffRole } from './chat-invite.ts';

export const sendMessageName = 'plugin_0000000000000000_send_message';
export const replyMessageName = 'plugin_0000000000000000_reply_message';
export const listColleaguesName = 'plugin_0000000000000000_list_colleagues';
export const checkWorkloadName = 'plugin_0000000000000000_check_workload';

const content = z.string().trim().min(1).max(360);
export const mailQuerySchema = z.strictObject({});
export function sendMessageSchema(roles: readonly StaffRole[], proposal = false) {
  const kinds: ('proposal' | 'consult')[] =
    proposal === true ? ['proposal', 'consult'] : ['consult'];
  return z.strictObject({ role: z.enum(roles), content, kind: z.enum(kinds) });
}
const replyKinds = ['clarify', 'answer', 'ask_owner', 'deliver'] as const;
export const replyMessageSchema = (replies: readonly (typeof replyKinds)[number][] = replyKinds) =>
  z.strictObject({ content, kind: z.enum(replies) });

export type SendMessage = z.infer<ReturnType<typeof sendMessageSchema>>;
export type ReplyMessage = z.infer<ReturnType<typeof replyMessageSchema>>;

/** 发信人与回复所属的私信由游戏指定。模型不能自行指定线程或抄送对象。 */
interface MailActions {
  roles: readonly StaffRole[];
  proposal?: boolean;
  send?: (input: SendMessage) => { note: string };
  replies?: readonly ReplyMessage['kind'][];
  reply?: (input: ReplyMessage) => { note: string };
}
export interface MailHandlers extends MailActions {
  colleagues?: () => string;
  workload?: () => string;
}
export interface MailTools extends MailActions {
  colleagues?: (usage?: unknown) => Promise<string>;
  workload?: (usage?: unknown) => Promise<string>;
}
