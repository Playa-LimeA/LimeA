import type { FilePart } from 'ai';
import type { ImageRequestPolicy } from '../../shared/contracts/image-policy.ts';

/** Immutable prepared image; credentials and provider clients stay outside the harness. */
export interface RequestImage {
  variantId: string;
  data: Uint8Array;
  mediaType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
  bytes: number;
  width: number;
  height: number;
}
export interface ModelImageRoute {
  policy: Readonly<ImageRequestPolicy>;
  /** A failure falls back the whole request to inline images under its separate budget. */
  resolveFiles?(
    images: readonly RequestImage[],
    signal: AbortSignal,
  ): Promise<ReadonlyMap<string, FilePart['data']>>;
}
