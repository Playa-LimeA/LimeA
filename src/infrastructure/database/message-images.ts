import type { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import type { MessageImageStore } from '../../application/ports/message-image-store.ts';
import type { MessageImage } from '../../shared/contracts/local-images.ts';
import {
  messageImageInputSchema,
  previewImageSchema,
} from '../../shared/contracts/local-images.ts';
import { fail } from './errors.ts';

export function createMessageImageRepositories(
  db: DatabaseSync,
  transact: <T>(fn: () => T) => T,
): {
  [K in keyof MessageImageStore]: (
    ...args: Parameters<MessageImageStore[K]>
  ) => Awaited<ReturnType<MessageImageStore[K]>>;
} {
  const owner = (messageId: string, sessionId: string) => {
    if (
      !db
        .prepare("SELECT 1 FROM messages WHERE message_id=? AND session_id=? AND role='assistant'")
        .get(messageId, sessionId)
    )
      fail('image-reference-missing', '图片消息不存在');
  };
  return {
    getSavedMessageImage(raw) {
      const input = messageImageInputSchema.parse(raw);
      owner(input.messageId, input.sessionId);
      const row = db
        .prepare(
          'SELECT m.metadata_json,b.image_json FROM message_images m LEFT JOIN message_image_blobs b ON b.sha256=m.sha256 WHERE m.message_id=? AND m.source=?',
        )
        .get(input.messageId, input.source);
      return row
        ? {
            ...(JSON.parse(String(row['metadata_json'])) as MessageImage),
            ...(row['image_json']
              ? { image: previewImageSchema.parse(JSON.parse(String(row['image_json']))) }
              : {}),
          }
        : null;
    },
    saveMessageImage({ value, ...raw }) {
      const input = messageImageInputSchema.parse(raw);
      owner(input.messageId, input.sessionId);
      const { image, ...metadata } = value;
      const serialized = image ? JSON.stringify(previewImageSchema.parse(image)) : null;
      const sha = serialized ? createHash('sha256').update(serialized).digest('hex') : null;
      transact(() => {
        const existing = db
          .prepare('SELECT metadata_json FROM message_images WHERE message_id=? AND source=?')
          .get(input.messageId, input.source);
        if (
          existing &&
          (JSON.parse(String(existing['metadata_json'])) as MessageImage).state !== 'pending'
        )
          return;
        if (sha)
          db.prepare('INSERT OR IGNORE INTO message_image_blobs VALUES (?,?)').run(sha, serialized);
        db.prepare(
          'INSERT INTO message_images VALUES (?,?,?,?) ON CONFLICT(message_id,source) DO UPDATE SET metadata_json=excluded.metadata_json,sha256=excluded.sha256',
        ).run(input.messageId, input.source, JSON.stringify(metadata), sha);
      });
    },
    findReadableImage({ sessionId, path }) {
      return Boolean(
        db
          .prepare(
            "SELECT 1 FROM tool_executions t JOIN runs r ON r.run_id=t.run_id WHERE r.session_id=? AND t.name='ReadImage' AND t.status='succeeded' AND json_extract(t.result_json,'$.filePath')=? LIMIT 1",
          )
          .get(sessionId, path),
      );
    },
  };
}
