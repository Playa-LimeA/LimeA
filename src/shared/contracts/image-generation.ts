import { z } from 'zod';
import { imageReadResultSchema } from './tools/image-read.ts';

export const IMAGE_SERVICE_ID = 'limea.image-generation';
export const IMAGE_DEFAULT_ENDPOINT = 'https://api.openai.com/v1';
const endpoint = z
  .string()
  .trim()
  .max(2048)
  .url()
  .refine((value) => {
    if (!URL.canParse(value)) return false;
    const u = new URL(value);
    return (
      ['https:', 'http:'].includes(u.protocol) && !u.username && !u.password && !u.search && !u.hash
    );
  })
  .transform((value) => new URL(value).href.replace(/\/+$/, ''));
export const imageConfigSchema = z
  .object({
    enabled: z.boolean(),
    endpoint,
    model: z.string().trim().min(1).max(160),
    references: z.enum(['auto', 'text', 'images']),
    expectedRevision: z.number().int().nonnegative(),
  })
  .strict();
export const saveImageConfigSchema = imageConfigSchema.extend({
  apiKey: z.string().trim().min(1).max(4096).optional(),
});
export type ImageConfigWrite = z.infer<typeof imageConfigSchema>;
export type ImageConfig = Omit<ImageConfigWrite, 'expectedRevision'> & {
  revision: number;
  hasKey: boolean;
  maxReferences: number;
};
export const imagePreviewRequest = z
  .object({
    sessionId: z.string().min(1),
    messageId: z.string().min(1),
    executionId: z.uuid(),
    reference: z.literal('message').optional(),
  })
  .strict();
export type ImagePreviewRequest = z.infer<typeof imagePreviewRequest>;
export type ImageModelTestOutcome =
  | 'visible'
  | 'unauthorized'
  | 'forbidden'
  | 'modelUnavailable'
  | 'lookupUnavailable'
  | 'rateLimited'
  | 'quotaExceeded'
  | 'serviceError'
  | 'invalidResponse'
  | 'networkError'
  | 'timeout'
  | 'settingsChanged'
  | 'keyUnavailable';
export interface ImageModelTestResult {
  outcome: ImageModelTestOutcome;
  status?: number;
  elapsedMs: number;
}
export interface ImageGenerationApi {
  getImageGenerationSettings(): Promise<ImageConfig>;
  testImageGenerationModel(expectedRevision: number): Promise<ImageModelTestResult>;
  saveImageGenerationSettings(input: z.infer<typeof saveImageConfigSchema>): Promise<ImageConfig>;
  getGeneratedImage(input: ImagePreviewRequest): Promise<{ data: Uint8Array; mediaType: string }>;
}
const ref = z.templateLiteral([z.enum(['attachment:', 'generated:']), z.uuid()]);
const prompt = z.string().trim().min(1).max(12000);
export const generateTextImageInput = z.object({ prompt }).strict();
export function imageInputWithReferences(limit: number) {
  return generateTextImageInput.extend({
    referenceImages: z.array(ref).min(1).max(limit).optional(),
  });
}
export function imageInputWithCharacterReferences(limit: number) {
  return imageInputWithReferences(limit).extend({
    useCharacterReferences: z.literal(true).optional(),
  });
}
export const generateImageInput = imageInputWithCharacterReferences(16);
export type GenerateImageInput = z.infer<typeof generateImageInput>;
export const generatedImageResult = z
  .object({ type: z.literal('generated-image'), image: imageReadResultSchema })
  .strict();
export type GeneratedImageResult = z.infer<typeof generatedImageResult>;
export function generatedImageReceipt({ image }: GeneratedImageResult) {
  return {
    reference: `generated:${image.imageRefId}`,
    width: image.width,
    height: image.height,
    mediaType: image.mediaType,
  };
}
