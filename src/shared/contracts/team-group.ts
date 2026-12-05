import { z } from 'zod';
import { teamMemberId } from './team-messaging.ts';

export const teamGroupMentionLimit = 3;
export const teamGroupNameLimit = 80;

const roomId = z.string().startsWith('room:').max(128);
const recordId = z.string().uuid();
const memberIds = z.array(teamMemberId);
const name = z.string().trim().min(1).max(teamGroupNameLimit);
const attempt = z.number().int().nonnegative();
const roundTarget = { roomId, batchId: recordId, generation: attempt };

export const legacyTeamGroupDepartment = z
  .object({
    id: roomId,
    name: z.string().trim().min(1),
    memberIds,
    createdAt: z.number().int().nonnegative(),
  })
  .strict();

export type LegacyTeamGroupDepartment = z.infer<typeof legacyTeamGroupDepartment>;

export const teamGroupReplyModeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('mentions') }).strict(),
  z.object({ kind: z.literal('everyone') }).strict(),
  z.object({ kind: z.literal('member'), memberId: teamMemberId.optional() }).strict(),
  z.object({ kind: z.literal('auto'), fallbackMemberId: teamMemberId.optional() }).strict(),
]);

export type TeamGroupReplyMode = z.infer<typeof teamGroupReplyModeSchema>;

export function teamGroupDefaultMemberIds(
  mode: TeamGroupReplyMode,
  eligible: readonly string[],
): string[] {
  switch (mode.kind) {
    case 'mentions':
      return [];
    case 'everyone':
    case 'auto':
      return [...eligible];
    case 'member': {
      const chosen =
        mode.memberId && eligible.includes(mode.memberId) ? mode.memberId : eligible[0];
      return chosen ? [chosen] : [];
    }
  }
}

export const teamGroupAudienceSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('none') }).strict(),
  z
    .object({ kind: z.literal('default'), expectedRevision: attempt, expectedMemberIds: memberIds })
    .strict(),
  z
    .object({ kind: z.literal('members'), memberIds: memberIds.min(1).max(teamGroupMentionLimit) })
    .strict(),
  z.object({ kind: z.literal('everyone'), expectedMemberIds: memberIds }).strict(),
]);

export type TeamGroupAudience = z.infer<typeof teamGroupAudienceSchema>;

export const teamGroupRequestSchema = z.discriminatedUnion('op', [
  z
    .object({ op: z.literal('initialize'), departments: z.array(legacyTeamGroupDepartment) })
    .strict(),
  z.object({ op: z.literal('list') }).strict(),
  z.object({ op: z.literal('create'), name, memberIds: memberIds.min(2) }).strict(),
  z.object({ op: z.literal('rename'), roomId, name }).strict(),
  z
    .object({
      op: z.literal('setReplyMode'),
      roomId,
      replyMode: teamGroupReplyModeSchema,
      expectedRevision: attempt,
    })
    .strict(),
  z.object({ op: z.literal('addMembers'), roomId, memberIds: memberIds.min(1) }).strict(),
  z.object({ op: z.literal('removeMember'), roomId, memberId: teamMemberId }).strict(),
  z.object({ op: z.literal('open'), roomId }).strict(),
  z
    .object({
      op: z.literal('send'),
      roomId,
      requestKey: recordId,
      text: z.string().trim().min(1).max(1_048_576),
      replyToId: recordId.optional(),
      audience: teamGroupAudienceSchema,
      guidanceTarget: z.object({ batchId: recordId, generation: attempt }).strict().optional(),
    })
    .strict(),
  z.object({ op: z.literal('stop'), ...roundTarget }).strict(),
  z.object({ op: z.literal('continue'), ...roundTarget }).strict(),
  z.object({ op: z.literal('cancelRemaining'), ...roundTarget }).strict(),
  z.object({ op: z.literal('retry'), roomId, replyId: recordId, attempt }).strict(),
]);

export type TeamGroupRequest = z.infer<typeof teamGroupRequestSchema>;

export const teamGroupPluginRequestSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('pluginTools'), roomId }).strict(),
  z
    .object({
      op: z.literal('setPluginTool'),
      roomId,
      toolName: z
        .string()
        .regex(/^plugin_[a-f0-9]{16}_[a-z0-9_]+$/)
        .max(128),
      allowed: z.boolean(),
      expectedConnection: z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .optional(),
    })
    .strict(),
]);
export const teamGroupApiRequestSchema = z.union([
  teamGroupRequestSchema,
  teamGroupPluginRequestSchema,
]);
export type TeamGroupApiRequest = z.infer<typeof teamGroupApiRequestSchema>;
export type TeamGroupPluginRequest = z.infer<typeof teamGroupPluginRequestSchema>;

export type TeamGroupPluginGroupStatus =
  | 'available'
  | 'not-installed-or-disabled'
  | 'not-connected'
  | 'ordinary-grant-required'
  | 'pending-restart'
  | 'load-failed'
  | 'reauthorization-required';

export interface TeamGroupPluginTool {
  pluginId: string;
  pluginName: string;
  toolName: string;
  title: string;
  scopeNote?: 'github-write' | 'dida365-list-tasks' | 'notion-request-write';
  available: boolean;
  allowed: boolean;
  consentRevision?: string;
}

export interface TeamGroupPluginGroup {
  pluginId: string;
  pluginName: string;
  status: TeamGroupPluginGroupStatus;
  tools: TeamGroupPluginTool[];
}
export type TeamGroupGuidanceTarget = NonNullable<
  Extract<TeamGroupRequest, { op: 'send' }>['guidanceTarget']
>;

export const teamGroupRunRefSchema = z
  .object({ replyId: recordId, attempt: attempt.min(1), generation: attempt })
  .strict();

export type TeamGroupRunRef = z.infer<typeof teamGroupRunRefSchema>;

export interface TeamGroupDepartment extends LegacyTeamGroupDepartment {
  eligibleMemberIds: string[];
  replyMode: TeamGroupReplyMode;
  replyModeRevision: number;
  lastMessage: { text: string; createdAt: number } | null;
}

export type TeamGroupReplyStatus =
  | 'queued'
  | 'running'
  | 'stopping'
  | 'unconfirmed'
  | 'paused'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'interrupted';

export type TeamGroupReplyToolStatus =
  | 'call-succeeded'
  | 'call-failed'
  | 'call-cancelled'
  | 'outcome-unknown'
  | 'schedule-created'
  | 'write-confirmed';

export interface TeamGroupReplyTool {
  title: string;
  status: TeamGroupReplyToolStatus;
  count: number;
}

export interface TeamGroupReply {
  pendingApprovals?: import('./approvals.ts').TeamGroupPendingApproval[];
  scheduleReceipts?: { automationId: string; title: string }[];
  tools?: TeamGroupReplyTool[];
  toolCalls?: number;
  id: string;
  characterId: string;
  authorName: string;
  status: TeamGroupReplyStatus;
  attempt: number;
  text: string | null;
  publishedSequence: number | null;
  /** 已发布回复的后台会话与输出消息，仅用于语音朗读由后台取文字。 */
  sessionId?: string;
  messageId?: string;
  publishedAt: number | null;
  errorCode: string | null;
  retryable: boolean;
}

export interface TeamGroupMessage {
  schedule?: { automationId: string; title: string };
  id: string;
  sequence: number;
  text: string;
  createdAt: number;
  replyToId: string | null;
  replies: TeamGroupReply[];
}

export interface TeamGroupBatch {
  id: string;
  generation: number;
  status: 'routing' | 'running' | 'paused' | 'stopping' | 'unconfirmed';
}

export interface TeamGroupRoom {
  roomId: string;
  replyMode: TeamGroupReplyMode;
  replyModeRevision: number;
  batch: TeamGroupBatch | null;
  messages: TeamGroupMessage[];
  instanceId?: string;
  version?: number;
}

export type TeamGroupResult =
  | { kind: 'departments'; departments: TeamGroupDepartment[]; createdRoomId?: string }
  | { kind: 'room'; room: TeamGroupRoom }
  | {
      kind: 'plugin-tools';
      tools: TeamGroupPluginTool[];
      groups: TeamGroupPluginGroup[];
    }
  | { kind: 'error'; code: string };

export interface TeamGroupChange {
  pluginTools?: boolean;
  plans?: boolean;
  roomId?: string;
  departments?: boolean;
}
