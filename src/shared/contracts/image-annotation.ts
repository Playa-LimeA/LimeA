import { z } from 'zod';

const ratio = z.number().finite().min(0).max(1);
const hex = z.string().regex(/^[a-f0-9]{64}$/);

export const annotationBoxSchema = z
  .strictObject({ x: ratio, y: ratio, width: ratio, height: ratio })
  .refine((value) => value.width >= 0.002 && value.height >= 0.002, 'annotation-box-too-small')
  .refine(
    (value) => value.x + value.width <= 1 && value.y + value.height <= 1,
    'annotation-box-oob',
  );

export const annotationItemSchema = z.strictObject({
  id: z.string().uuid(),
  index: z.number().int().min(1).max(10_000),
  createdAt: z.number().int().nonnegative(),
  note: z.string().max(200).optional(),
  kind: z.literal('rect'),
  box: annotationBoxSchema,
});

/** 标注只归属一张已保存的消息快照；坐标一律相对图片宽高的 0..1 比例。 */
export const annotationDocumentSchema = z
  .strictObject({
    version: z.literal(1),
    target: z.strictObject({
      messageId: z.string().min(1).max(128),
      source: z.string().min(1).max(4096),
    }),
    nextIndex: z.number().int().min(1).max(10_001),
    image: z.strictObject({
      width: z.number().int().min(1).max(32_768),
      height: z.number().int().min(1).max(32_768),
      snapshotSha256: hex.optional(),
    }),
    items: z.array(annotationItemSchema).max(64),
  })
  .refine(
    (value) => new Set(value.items.map((item) => item.id)).size === value.items.length,
    'annotation-item-duplicate',
  )
  .refine(
    (value) => new Set(value.items.map((item) => item.index)).size === value.items.length,
    'annotation-index-duplicate',
  )
  .refine(
    (value) => value.items.every((item) => item.index < value.nextIndex),
    'annotation-index-ahead',
  );

export type AnnotationBox = z.infer<typeof annotationBoxSchema>;
export type AnnotationItem = z.infer<typeof annotationItemSchema>;
export type AnnotationDocument = z.infer<typeof annotationDocumentSchema>;

export const imageAnnotationInputSchema = z.strictObject({
  sessionId: z.string().min(1).max(128),
  messageId: z.string().min(1).max(128),
  source: z.string().min(1).max(4096),
});

export const imageAnnotationSaveSchema = imageAnnotationInputSchema.extend({
  document: annotationDocumentSchema,
});

export type ImageAnnotationInput = z.infer<typeof imageAnnotationInputSchema>;
export type ImageAnnotationSave = z.infer<typeof imageAnnotationSaveSchema>;

export interface ImageAnnotationRecord {
  document: AnnotationDocument;
  bytes: number;
  updatedAt: number;
}

/** 只插清单的原因；界面据此说明「本次已插入草稿的内容」。 */
export const annotationInsertReasonSchema = z.enum([
  'workspace-mismatch',
  'no-relative-path',
  'version-changed',
  'source-too-large',
  'read-image-unavailable',
  'preview-missing',
]);
export type AnnotationInsertReason = z.infer<typeof annotationInsertReasonSchema>;

/** 二选一：要么给出核对通过的相对路径，要么给出只插清单的原因。 */
export type ImageAnnotationInsertPlan =
  { relativePath: string } | { reason: AnnotationInsertReason };

/** 渲染进程经 preload 访问标注存储；读写都按已保存快照归属。 */
export interface ImageAnnotationsApi {
  getImageAnnotation(input: ImageAnnotationInput): Promise<ImageAnnotationRecord | null>;
  saveImageAnnotation(input: ImageAnnotationSave): Promise<void>;
  /** 插入草稿前由后台核对「能不能把原图路径写给模型」。 */
  planImageAnnotationInsert(input: ImageAnnotationInput): Promise<ImageAnnotationInsertPlan>;
}

/** 文档序列化后的字节上限，与迁移 0080 的 CHECK 保持一致。 */
export const ANNOTATION_DOCUMENT_MAX_BYTES = 262_144;
