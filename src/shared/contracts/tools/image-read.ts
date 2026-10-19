import { z } from 'zod';
import type { ToolPromptLanguage } from './tool-prompt-language.ts';
import { IMAGE_SOURCE_MAX_BYTES } from '../image-policy.ts';

export const IMAGE_MAX_FILE_BYTES = IMAGE_SOURCE_MAX_BYTES;
export const IMAGE_READ_TIMEOUT_MS = 10_000;
export const IMAGE_ERROR_CODES = [
  'image-model-unsupported',
  'image-reference-missing',
  'image-access-denied',
  'image-type-unsupported',
  'image-size-exceeded',
  'image-dimensions-exceeded',
  'image-request-limit',
  'image-file-changed',
  'image-read-failed',
  'image-invalid-input',
  'image-timeout',
  'image-cancelled',
] as const;
export const imageReferenceIdSchema = z.string().uuid();
export function imageReadInputSchemaForLanguage(language: ToolPromptLanguage) {
  return z
    .object({
      file_path: z
        .string()
        .min(1)
        .max(4096)
        .refine((value) => !value.includes('\0') && !/[\uD800-\uDFFF]/u.test(value))
        .optional()
        .describe(
          language === 'zh-CN'
            ? '工作区相对路径或受当前运行权限控制的绝对路径，与 image_ref_id 恰好提供一个'
            : 'Workspace-relative or permission-controlled absolute path; provide exactly one of file_path and image_ref_id',
        ),
      image_ref_id: imageReferenceIdSchema
        .optional()
        .describe(
          language === 'zh-CN'
            ? '当前会话历史图片的引用 ID，与 file_path 恰好提供一个'
            : 'Image reference ID from this conversation; provide exactly one of image_ref_id and file_path',
        ),
    })
    .strict()
    .refine((value) => Boolean(value.file_path) !== Boolean(value.image_ref_id));
}
export const imageReadInputSchema = imageReadInputSchemaForLanguage('en-US');
export type ImageReadInput = z.infer<typeof imageReadInputSchema>;
export const imageReadResultSchema = z
  .object({
    type: z.literal('image-reference'),
    imageRefId: imageReferenceIdSchema,
    filePath: z.string().min(1).max(4096),
    mediaType: z.enum(['image/jpeg', 'image/png', 'image/webp', 'image/gif']),
    sizeBytes: z.number().int().positive().max(IMAGE_MAX_FILE_BYTES),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    width: z.number().int().positive().max(8192).optional(),
    height: z.number().int().positive().max(8192).optional(),
    originalDimensions: z
      .object({ width: z.number().int().positive(), height: z.number().int().positive() })
      .strict()
      .optional(),
  })
  .strict();
export type ImageReadResult = z.infer<typeof imageReadResultSchema>;
