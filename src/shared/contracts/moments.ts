import { z } from 'zod';

export const levels = ['off', 'low', 'medium', 'high'] as const;
export const paces = ['quiet', 'regular', 'lively'] as const;
export const interactionModes = ['respond-only', ...paces] as const;
export const actions = ['post', 'comment', 'like'] as const;
export type Level = (typeof levels)[number];
export type Pace = (typeof paces)[number];
export type InteractionMode = (typeof interactionModes)[number];
export type CircleAction = (typeof actions)[number];

const id = z.string().min(1).max(128);
const memberSchema = z
  .object({
    joined: z.boolean(),
    post: z.enum(levels),
    comment: z.enum(levels),
    like: z.enum(levels),
  })
  .strict();
export type MemberPrefs = z.infer<typeof memberSchema>;
export const defaultMember: MemberPrefs = {
  joined: false,
  post: 'low',
  comment: 'medium',
  like: 'medium',
};
export const userId = '$user';

export interface Actor {
  id: string;
  name: string;
}
export interface MomentReply {
  id: string;
  author: Actor;
  text: string;
  target?: Actor;
  replyTo?: string;
  replyNotices?: MomentReplyNotice[];
}
export interface MomentPost {
  id: string;
  author: Actor;
  text: string;
  at: number;
  mentions: Actor[];
  likes: Actor[];
  replies: MomentReply[];
  replyNotices?: MomentReplyNotice[];
}
export interface MomentReplyNotice {
  id: number;
  name: string;
  state: 'pending' | 'failed' | 'no-model' | 'unknown' | 'daily-cap';
  retryable: boolean;
}
const cursor = z.object({ at: z.number().int().nonnegative(), id }).strict();
export type MomentsCursor = z.infer<typeof cursor>;
export interface MomentsState {
  enabled: boolean;
  characterInteractionEnabled: boolean | null;
  pace: InteractionMode;
  members: Record<string, MemberPrefs>;
  posts: MomentPost[];
  revision: number;
  status: 'ready' | 'no-model' | 'failed';
  nextBefore: MomentsCursor | null;
}

// The desktop can write only as its user. Generated actors and targets are resolved by the backend.
export const momentsRequestSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('read'), before: cursor.optional() }).strict(),
  z.object({ op: z.literal('enable'), enabled: z.boolean() }).strict(),
  z.object({ op: z.literal('character-interaction'), enabled: z.boolean() }).strict(),
  z
    .object({ op: z.literal('retry-reply'), postId: id, reactionId: z.number().int().positive() })
    .strict(),
  z.object({ op: z.literal('pace'), pace: z.enum(interactionModes) }).strict(),
  z
    .object({
      op: z.literal('member'),
      characterId: id,
      change: memberSchema.partial().refine((patch) => Object.keys(patch).length > 0),
    })
    .strict(),
  z
    .object({
      op: z.literal('post'),
      id,
      text: z.string().trim().min(1).max(2000),
      mentions: z.array(id).max(128),
    })
    .strict(),
  z
    .object({
      op: z.literal('comment'),
      id,
      postId: id,
      text: z.string().trim().min(1).max(500),
      replyTo: id.optional(),
      mentions: z.array(id).max(16).optional(),
    })
    .strict(),
  z.object({ op: z.literal('like'), postId: id, liked: z.boolean() }).strict(),
]);
export type MomentsRequest = z.infer<typeof momentsRequestSchema>;
