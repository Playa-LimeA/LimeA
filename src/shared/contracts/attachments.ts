import { z } from 'zod';
import { teamMemberId } from './team-messaging.ts';

/** 每条消息最多附件数；同时也是单个草稿的暂存上限。 */
export const ATTACHMENT_MAX_COUNT = 10;
/** 单个文本附件上限。 */
export const ATTACHMENT_TEXT_MAX_BYTES = 256 * 1024;
/** 同一条消息（或草稿）里文本附件合计上限。 */
export const ATTACHMENT_TEXT_TOTAL_MAX_BYTES = 512 * 1024;
/** 同时进行的暂存任务上限。 */
export const ATTACHMENT_STAGE_CONCURRENCY = 2;
export const ATTACHMENT_NAME_MAX_LENGTH = 255;

export const attachmentIdSchema = z.string().uuid();
export const attachmentDraftIdSchema = z.string().uuid();

export const messageAttachmentSchema = z
  .object({
    attachmentId: attachmentIdSchema,
    kind: z.enum(['image', 'text']),
    name: z.string().min(1).max(ATTACHMENT_NAME_MAX_LENGTH),
    bytes: z.number().int().nonnegative(),
    mediaType: z.string().min(1).max(128),
    image: z
      .object({
        width: z.number().int().positive(),
        height: z.number().int().positive(),
        sha256: z.string().regex(/^[a-f0-9]{64}$/),
      })
      .strict()
      .optional(),
    text: z.object({ chars: z.number().int().nonnegative() }).strict().optional(),
    /** 已从后续模型请求中省略（仅已发送的图片附件）。 */
    omitted: z.literal(true).optional(),
  })
  .strict();
export type MessageAttachment = z.infer<typeof messageAttachmentSchema>;

export const attachmentIdsSchema = z
  .array(attachmentIdSchema)
  .max(ATTACHMENT_MAX_COUNT)
  .refine((ids) => new Set(ids).size === ids.length, '附件不能重复');

/** 渲染进程可见的附件请求；所有者键由主进程补上，不接受页面传入。 */
export const createAttachmentDraftInputSchema = z.union([
  z.object({ sessionId: z.string().min(1).max(192).nullable() }).strict(),
  z.object({ teamCharacterId: teamMemberId }).strict(),
]);
export const stageAttachmentBytesInputSchema = z
  .object({
    draftId: attachmentDraftIdSchema,
    attachmentId: attachmentIdSchema,
    name: z.string().min(1).max(4096),
    bytes: z.instanceof(Uint8Array),
  })
  .strict();
export const attachmentRefInputSchema = z
  .object({ draftId: attachmentDraftIdSchema, attachmentId: attachmentIdSchema })
  .strict();
export const attachmentDraftInputSchema = z.object({ draftId: attachmentDraftIdSchema }).strict();
export const attachmentPreviewInputSchema = z.discriminatedUnion('scope', [
  z
    .object({
      scope: z.literal('draft'),
      draftId: attachmentDraftIdSchema,
      attachmentId: attachmentIdSchema,
    })
    .strict(),
  z
    .object({
      scope: z.literal('queue'),
      sessionId: z.string().min(1).max(192),
      inputId: z.string().min(1).max(192),
      attachmentId: attachmentIdSchema,
    })
    .strict(),
  z
    .object({
      scope: z.literal('message'),
      sessionId: z.string().min(1).max(192),
      messageId: z.string().min(1).max(192),
      attachmentId: attachmentIdSchema,
    })
    .strict(),
]);
export type CreateAttachmentDraftInput = z.infer<typeof createAttachmentDraftInputSchema>;
export type StageAttachmentBytesInput = z.infer<typeof stageAttachmentBytesInputSchema>;
export type AttachmentRefInput = z.infer<typeof attachmentRefInputSchema>;
export type AttachmentDraftInput = z.infer<typeof attachmentDraftInputSchema>;
export type AttachmentPreviewInput = z.infer<typeof attachmentPreviewInputSchema>;

export type AttachmentPreview =
  | { kind: 'image'; mediaType: string; data: Uint8Array; name: string }
  | { kind: 'text'; mediaType: string; text: string; name: string };

/** 只保留文件名，去掉任何目录部分，并压掉控制字符。 */
export function attachmentDisplayName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? '';
  // eslint-disable-next-line no-control-regex
  const clean = base.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return (clean || 'attachment').slice(0, ATTACHMENT_NAME_MAX_LENGTH);
}
