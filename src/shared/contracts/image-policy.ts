/** Defaults adapted from dsh d7432673 attachment-local and llm-pi-ai. */
export const IMAGE_SOURCE_MAX_BYTES = 20 * 1024 * 1024;
export const IMAGE_MESSAGE_MAX_COUNT = 20;
export const IMAGE_MESSAGE_MAX_BYTES = 200 * 1024 * 1024;
export const IMAGE_SOURCE_MAX_PIXELS = 64_000_000;
export const IMAGE_SOURCE_MAX_DIMENSION = 8192;
export const IMAGE_NORMALIZED_MAX_PIXELS = 2048 * 2048;
export const IMAGE_NORMALIZED_MAX_DIMENSION = 8192;
export const IMAGE_NORMALIZED_TARGET_BYTES = 4 * 1024 * 1024;
export const IMAGE_INLINE_MAX_BYTES = 20 * 1024 * 1024;

/** Provider-specific request policy; byte targets are not hard per-image limits. */
export interface ImageRequestPolicy {
  target: 'generic' | 'deepseek';
  maxPixels: number;
  targetBytes: number;
  maxImages?: number;
  maxInlineBytes: number;
  maxFileBytes?: number;
  countQuantum?: number;
  fileByteQuantum?: number;
  inlineByteQuantum?: number;
}
export const DEFAULT_IMAGE_REQUEST_POLICY: Readonly<ImageRequestPolicy> = {
  target: 'generic',
  maxPixels: 2048 * 2048,
  targetBytes: 1024 * 1024,
  maxInlineBytes: IMAGE_INLINE_MAX_BYTES,
};
export const DEEPSEEK_IMAGE_REQUEST_POLICY: Readonly<ImageRequestPolicy> = {
  target: 'deepseek',
  maxPixels: 2048 * 2048,
  targetBytes: 2 * 1024 * 1024,
  maxImages: 600,
  maxInlineBytes: IMAGE_INLINE_MAX_BYTES,
  maxFileBytes: 128 * 1024 * 1024,
  countQuantum: 20,
  fileByteQuantum: 64 * 1024 * 1024,
  inlineByteQuantum: 10 * 1024 * 1024,
};
