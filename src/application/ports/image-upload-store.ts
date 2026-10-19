export interface ImageUploadRecord {
  uploadId: string;
  scope: string;
  variantId: string;
  fileId: string;
  bytes: number;
  createdAt: number;
  expiresAt: number;
}
/** Image uploads are credential-scoped cache entries; the credential itself is never stored here. */
export interface ImageUploadStore {
  findImageUpload(input: {
    scope: string;
    variantId: string;
    validAfter: number;
  }): Promise<ImageUploadRecord | null>;
  beginImageUpload(input: { uploadId: string; scope: string; variantId: string }): Promise<void>;
  finishImageUpload(input: ImageUploadRecord): Promise<void>;
  failImageUpload(uploadId: string): Promise<void>;
  invalidateImageUploads(input: { scope: string; fileIds: string[] }): Promise<void>;
  listImageUploadsForCleanup(input: { scope: string; limit: number }): Promise<ImageUploadRecord[]>;
  recoverImageUploads(): Promise<void>;
}
