import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type {
  ImageUploadStore,
  ImageUploadRecord,
} from '../../application/ports/image-upload-store.ts';
import { fail } from './errors.ts';
const scope = z.string().regex(/^[a-f0-9]{64}$/);
const variantId = z.string().min(1).max(192);
const uploadId = z.string().uuid();
const fileId = z.string().min(1).max(512);
const timestamp = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const columns =
  'upload_id AS uploadId,scope,variant_id AS variantId,file_id AS fileId,size_bytes AS bytes,created_at AS createdAt,expires_at AS expiresAt';
export function createImageUploadRepositories(db: DatabaseSync): {
  [K in keyof ImageUploadStore]: (
    ...args: Parameters<ImageUploadStore[K]>
  ) => Awaited<ReturnType<ImageUploadStore[K]>>;
} {
  return {
    findImageUpload(value) {
      const input = z.object({ scope, variantId, validAfter: timestamp }).strict().parse(value);
      return (
        (db
          .prepare(
            `SELECT ${columns} FROM image_uploads WHERE scope=? AND variant_id=? AND status='ready' AND expires_at>? ORDER BY expires_at DESC LIMIT 1`,
          )
          .get(input.scope, input.variantId, input.validAfter) as unknown as
          ImageUploadRecord | undefined) ?? null
      );
    },
    beginImageUpload(value) {
      const input = z.object({ uploadId, scope, variantId }).strict().parse(value);
      db.prepare(
        "INSERT INTO image_uploads(upload_id,scope,variant_id,status,created_at) VALUES (?,?,?,'uploading',?)",
      ).run(input.uploadId, input.scope, input.variantId, Date.now());
    },
    finishImageUpload(value) {
      const input = z
        .object({
          uploadId,
          scope,
          variantId,
          fileId,
          bytes: z
            .number()
            .int()
            .positive()
            .max(32 * 1024 * 1024),
          createdAt: timestamp,
          expiresAt: timestamp,
        })
        .strict()
        .refine((input) => input.expiresAt > input.createdAt)
        .parse(value);
      const result = db
        .prepare(
          "UPDATE image_uploads SET status='ready',file_id=?,size_bytes=?,created_at=?,expires_at=? WHERE upload_id=? AND scope=? AND variant_id=? AND status='uploading'",
        )
        .run(
          input.fileId,
          input.bytes,
          input.createdAt,
          input.expiresAt,
          input.uploadId,
          input.scope,
          input.variantId,
        );
      if (!result.changes) fail('image-upload-conflict', '图片上传意图不存在或已结束');
    },
    failImageUpload(value) {
      db.prepare(
        "UPDATE image_uploads SET status='unknown' WHERE upload_id=? AND status='uploading'",
      ).run(uploadId.parse(value));
    },
    invalidateImageUploads(value) {
      const input = z
        .object({ scope, fileIds: z.array(fileId).max(600) })
        .strict()
        .parse(value);
      const statement = db.prepare(
        "UPDATE image_uploads SET status='invalid' WHERE scope=? AND file_id=? AND status='ready'",
      );
      for (const id of input.fileIds) statement.run(input.scope, id);
    },
    listImageUploadsForCleanup(value) {
      const input = z
        .object({ scope, limit: z.number().int().min(1).max(100) })
        .strict()
        .parse(value);
      return db
        .prepare(
          `SELECT ${columns} FROM image_uploads WHERE scope=? AND status='ready' ORDER BY created_at ASC LIMIT ?`,
        )
        .all(input.scope, input.limit) as unknown as ImageUploadRecord[];
    },
    recoverImageUploads() {
      db.prepare("UPDATE image_uploads SET status='unknown' WHERE status='uploading'").run();
    },
  };
}
