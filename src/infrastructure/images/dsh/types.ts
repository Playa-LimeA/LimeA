/** LimeA types at the boundary of the adapted dsh image processors. */
export { requestImageDimensions, longEdgeDimensions } from './dimensions.ts';
export type { ProjectedDimensions } from './dimensions.ts';
export type ImageMediaType = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
export interface ImageAttachmentRef {
  attachmentId: string;
  mediaType: ImageMediaType;
  bytes: number;
  width: number;
  height: number;
  name?: string;
}
export interface StoredImageAttachment {
  ref: ImageAttachmentRef;
  data: Uint8Array;
}
export interface ImageRequestTarget {
  width: number;
  height: number;
  maxBytes: number;
}
export interface RequestImageAttachment {
  variantId: string;
  attachment: ImageAttachmentRef;
  data: Uint8Array;
  mediaType: ImageMediaType;
  bytes: number;
  width: number;
  height: number;
  depth: 'uchar';
  space: 'srgb';
  hasAlpha: boolean;
}
export const ImageVariantId = (value: string) => value;
export class AttachmentError extends Error {
  readonly code: string;
  constructor(message: string, code: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'AttachmentError';
    this.code = code;
  }
}
