import type { DatabaseSync } from 'node:sqlite';
import type { ImageAnnotationStore } from '../../application/ports/image-annotation-store.ts';
import type {
  AnnotationDocument,
  ImageAnnotationRecord,
} from '../../shared/contracts/image-annotation.ts';
import {
  ANNOTATION_DOCUMENT_MAX_BYTES,
  annotationDocumentSchema,
  imageAnnotationInputSchema,
} from '../../shared/contracts/image-annotation.ts';
import { fail } from './errors.ts';

interface SnapshotRow {
  metadata_json: string;
  image_json: string | null;
  sha256: string | null;
}

/**
 * 标注归属一张已保存的消息快照。快照状态存在 `message_images.metadata_json` 里，
 * 外键只保证父记录存在，挡不住 `pending` / `unavailable`，所以就绪判定只能在这一层做。
 */
export function createImageAnnotationRepositories(
  db: DatabaseSync,
  transact: <T>(fn: () => T) => T,
): {
  [K in keyof ImageAnnotationStore]: (
    ...args: Parameters<ImageAnnotationStore[K]>
  ) => Awaited<ReturnType<ImageAnnotationStore[K]>>;
} {
  const owner = (messageId: string, sessionId: string) => {
    if (
      !db
        .prepare("SELECT 1 FROM messages WHERE message_id=? AND session_id=? AND role='assistant'")
        .get(messageId, sessionId)
    )
      fail('image-reference-missing', '图片消息不存在');
  };
  const input = (raw: { sessionId: string; messageId: string; source: string }) => {
    const parsed = imageAnnotationInputSchema.safeParse(raw);
    if (!parsed.success) fail('image-annotation-invalid', '标注入参不合法');
    return parsed.data;
  };
  const parseDocument = (value: unknown, code: string): AnnotationDocument => {
    let source: unknown = value;
    if (typeof value === 'string') {
      try {
        source = JSON.parse(value);
      } catch {
        fail(code, '标注文档不是合法 JSON');
      }
    }
    const parsed = annotationDocumentSchema.safeParse(source);
    if (!parsed.success) {
      // 带上字段路径与原因，便于区分坐标、编号还是长度越界。
      const issue = parsed.error.issues[0];
      const where = issue?.path.join('.') ?? '';
      const reason = [where, issue?.message].filter(Boolean).join(' ');
      fail(code, `标注文档不合法${reason ? `：${reason}` : ''}`);
    }
    return parsed.data;
  };
  const snapshot = (messageId: string, source: string) =>
    db
      .prepare(
        'SELECT m.metadata_json,b.image_json,m.sha256 FROM message_images m LEFT JOIN message_image_blobs b ON b.sha256=m.sha256 WHERE m.message_id=? AND m.source=?',
      )
      .get(messageId, source) as unknown as SnapshotRow | undefined;
  return {
    getImageAnnotation(raw) {
      const key = input(raw);
      owner(key.messageId, key.sessionId);
      const row = db
        .prepare(
          'SELECT document_json,bytes,updated_at FROM image_annotations WHERE message_id=? AND source=?',
        )
        .get(key.messageId, key.source);
      if (!row) return null;
      const record: ImageAnnotationRecord = {
        document: parseDocument(String(row['document_json']), 'image-annotation-corrupt'),
        bytes: Number(row['bytes']),
        updatedAt: Number(row['updated_at']),
      };
      // 读取刷新最近访问时间：清理扫描按这一列排序，只看写入会让长期只读的标注先被删。
      db.prepare(
        'UPDATE image_annotations SET last_accessed=? WHERE message_id=? AND source=?',
      ).run(Date.now(), key.messageId, key.source);
      return record;
    },
    saveImageAnnotation({ document, now, ...raw }) {
      const key = input(raw);
      if (!Number.isSafeInteger(now) || now < 0) fail('image-annotation-invalid', '时间戳不合法');
      owner(key.messageId, key.sessionId);
      const parsed = parseDocument(document, 'image-annotation-invalid');
      if (parsed.target.messageId !== key.messageId || parsed.target.source !== key.source)
        fail('image-annotation-target-mismatch', '标注文档与目标快照不一致');
      const serialized = JSON.stringify(parsed);
      const bytes = Buffer.byteLength(serialized, 'utf8');
      // 当前 schema 的规模远小于 256 KiB，这条与迁移 0080 的 CHECK 一样是纵深防御。
      if (bytes > ANNOTATION_DOCUMENT_MAX_BYTES) fail('image-annotation-too-large', '标注文档过大');
      transact(() => {
        const saved = snapshot(key.messageId, key.source);
        if (!saved) fail('image-annotation-not-ready', '快照尚未保存');
        const metadata = JSON.parse(saved.metadata_json) as { state?: string };
        if (metadata.state === 'pending') fail('image-annotation-pending', '快照仍在捕获中');
        if (metadata.state !== 'ready') fail('image-annotation-unavailable', '快照不可用');
        if (!saved.image_json) fail('image-annotation-preview-missing', '快照缺少预览图片');
        db.prepare(
          'INSERT INTO image_annotations(message_id,source,document_json,bytes,last_accessed,updated_at) VALUES(?,?,?,?,?,?) ON CONFLICT(message_id,source) DO UPDATE SET document_json=excluded.document_json,bytes=excluded.bytes,last_accessed=excluded.last_accessed,updated_at=excluded.updated_at',
        ).run(key.messageId, key.source, serialized, bytes, now, now);
      });
    },
  };
}
