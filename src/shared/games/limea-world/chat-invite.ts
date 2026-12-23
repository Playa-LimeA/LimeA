import { z } from 'zod';
import { shortReplySchema } from './chat-reply.ts';
import type { staff } from './world.ts';

export type StaffRole = (typeof staff)[number];
export const inviteReplyName = 'plugin_0000000000000000_invite_reply';
export const inviteReplySchema = (roles: readonly StaffRole[]) =>
  shortReplySchema.extend({ role: z.enum(roles) });
export type InviteReply = z.infer<ReturnType<typeof inviteReplySchema>>;
