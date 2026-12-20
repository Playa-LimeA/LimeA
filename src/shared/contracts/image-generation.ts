import { z } from 'zod';
import { imageReadResultSchema } from './tools/image-read.ts';

export const IMAGE_SERVICE_ID = 'limea.image-generation';
export const IMAGE_DEFAULT_ENDPOINT = 'https://api.openai.com/v1';
export const IMAGE_GEMINI_DEFAULT_ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta';
export const IMAGE_MINIMAX_DEFAULT_ENDPOINT = 'https://api.minimax.cn/v1';
export const IMAGE_ARK_DEFAULT_ENDPOINT = 'https://ark.cn-beijing.volces.com/api/v3';
export const IMAGE_XAI_DEFAULT_ENDPOINT = 'https://api.x.ai/v1';

export const imageProtocolSchema = z.enum(['openai-images', 'google-gemini']);
export type ImageProtocol = z.infer<typeof imageProtocolSchema>;

export const imageEditTransportSchema = z.enum([
  'auto',
  'edits-multipart',
  'edits-json',
  'generations-json',
]);
export type ImageEditTransport = z.infer<typeof imageEditTransportSchema>;

export const imageResolutionSchema = z.enum(['auto', '1K', '2K', '4K']);
export type ImageResolution = z.infer<typeof imageResolutionSchema>;

export const imageAspectRatioSchema = z.enum([
  'auto',
  '1:1',
  '16:9',
  '9:16',
  '4:3',
  '3:4',
  '3:2',
  '2:3',
  '21:9',
]);
export type ImageAspectRatio = z.infer<typeof imageAspectRatioSchema>;

export type ImageTraceRoute =
  | 'GET /models/{id}'
  | 'POST /images/generations'
  | 'POST /images/edits'
  | 'POST /models/{id}:generateContent';

export interface ImageServicePreset {
  readonly id: 'openai' | 'gemini' | 'minimax' | 'ark' | 'xai';
  readonly protocol: ImageProtocol;
  readonly endpoint: string;
  readonly defaultModel: string;
  readonly models: readonly string[];
  readonly editTransport: ImageEditTransport;
  readonly defaultMaxReferences: number;
}

export const IMAGE_SERVICE_PRESETS: readonly ImageServicePreset[] = [
  {
    id: 'openai',
    protocol: 'openai-images',
    endpoint: IMAGE_DEFAULT_ENDPOINT,
    defaultModel: 'gpt-image-1.5',
    models: ['gpt-image-1.5', 'gpt-image-2', 'gpt-image-1', 'gpt-image-1-mini'],
    editTransport: 'edits-multipart',
    defaultMaxReferences: 16,
  },
  {
    id: 'gemini',
    protocol: 'google-gemini',
    endpoint: IMAGE_GEMINI_DEFAULT_ENDPOINT,
    defaultModel: 'gemini-3-pro-image-preview',
    models: [
      'gemini-3-pro-image-preview',
      'gemini-3.1-flash-image-preview',
      'gemini-2.5-flash-image',
    ],
    editTransport: 'auto',
    defaultMaxReferences: 14,
  },
  {
    id: 'minimax',
    protocol: 'openai-images',
    endpoint: IMAGE_MINIMAX_DEFAULT_ENDPOINT,
    defaultModel: 'MiniMax-H3-Image',
    models: ['MiniMax-H3-Image', 'MiniMax-H3-Image-Highspeed'],
    editTransport: 'edits-multipart',
    defaultMaxReferences: 16,
  },
  {
    id: 'ark',
    protocol: 'openai-images',
    endpoint: IMAGE_ARK_DEFAULT_ENDPOINT,
    defaultModel: 'doubao-seedream-5-5-261028',
    models: [
      'doubao-seedream-5-5-261028',
      'doubao-seedream-5-0-pro',
      'doubao-seedream-5-0-lite',
      'doubao-seedream-4-5',
      'doubao-seedream-4-0',
    ],
    editTransport: 'generations-json',
    defaultMaxReferences: 10,
  },
  {
    id: 'xai',
    protocol: 'openai-images',
    endpoint: IMAGE_XAI_DEFAULT_ENDPOINT,
    defaultModel: 'grok-imagine-image-2.0',
    models: ['grok-imagine-image-2.0', 'grok-2-image'],
    editTransport: 'edits-json',
    defaultMaxReferences: 5,
  },
];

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
    protocol: imageProtocolSchema.default('openai-images'),
    endpoint,
    model: z.string().trim().min(1).max(160),
    references: z.enum(['auto', 'text', 'images']),
    editTransport: imageEditTransportSchema.default('auto'),
    referenceLimit: z.number().int().min(1).max(16).nullable().default(null),
    resolution: imageResolutionSchema.default('auto'),
    expectedRevision: z.number().int().nonnegative(),
  })
  .strict();
export const saveImageConfigSchema = imageConfigSchema.extend({
  apiKey: z.string().trim().min(1).max(4096).optional(),
});
export type ImageConfigWrite = z.output<typeof imageConfigSchema>;
export type ImageConfigWriteInput = z.input<typeof imageConfigSchema>;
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
export const imageOutputRequest = imagePreviewRequest.omit({ reference: true });
export type ImageOutputRequest = z.infer<typeof imageOutputRequest>;
export const imageOutputTargetSchema = z
  .object({
    root: z.string().min(1),
    rootIdentity: z.string().min(1),
    path: z.string().min(1),
    parentIdentity: z.string().min(1).optional(),
  })
  .strict();
export type ImageOutputTarget = z.infer<typeof imageOutputTargetSchema>;
export const generatedImageOutputSchema = z
  .object({
    path: z.string().min(1),
    status: z.enum(['saving', 'saved', 'failed', 'unknown']),
    errorCode: z.string().min(1).optional(),
  })
  .strict();
export type GeneratedImageOutput = z.infer<typeof generatedImageOutputSchema>;
export type GeneratedImageOutputView = GeneratedImageOutput & { canRetry: boolean };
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
  saveImageGenerationSettings(input: z.input<typeof saveImageConfigSchema>): Promise<ImageConfig>;
  getGeneratedImage(input: ImagePreviewRequest): Promise<{
    data: Uint8Array;
    mediaType: string;
    output?: GeneratedImageOutputView;
  }>;
  retryGeneratedImageOutput(input: ImageOutputRequest): Promise<GeneratedImageOutputView>;
}
const ref = z.templateLiteral([z.enum(['attachment:', 'generated:']), z.uuid()]);
const prompt = z.string().trim().min(1).max(12000);
export const generateTextImageInput = z
  .object({
    prompt,
    aspectRatio: imageAspectRatioSchema.optional(),
    outputPath: z.string().trim().min(1).max(1024).optional(),
  })
  .strict();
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
  .object({
    type: z.literal('generated-image'),
    image: imageReadResultSchema,
    output: generatedImageOutputSchema.optional(),
  })
  .strict();
export type GeneratedImageResult = z.infer<typeof generatedImageResult>;
export function generatedImageReceipt({ image, output }: GeneratedImageResult) {
  return {
    reference: `generated:${image.imageRefId}`,
    width: image.width,
    height: image.height,
    mediaType: image.mediaType,
    ...(output ? { output } : {}),
  };
}
