import type { DatabaseSync } from 'node:sqlite';
import type {
  ImageGenerationStore,
  ImageServiceRecord,
} from '../../application/ports/image-generation-store.ts';
import { imageReadResultSchema } from '../../shared/contracts/tools/image-read.ts';
import { modelMessagePredicate } from './conversation-command-messages.ts';
import { generatedImageResult } from '../../shared/contracts/image-generation.ts';
import { generatedImageSources } from '../../shared/local-image-reference.ts';
import { recoverStagedGeneratedImages } from './image-outputs.ts';

export function createImageGenerationRepositories(
  db: DatabaseSync,
  transact: <T>(action: () => T) => T,
): {
  [K in keyof ImageGenerationStore]: (
    ...args: Parameters<ImageGenerationStore[K]>
  ) => Awaited<ReturnType<ImageGenerationStore[K]>>;
} {
  function getImageService(): ImageServiceRecord {
    const row = db
      .prepare(
        'SELECT revision,enabled,protocol,endpoint,model,reference_mode AS refs,edit_transport AS editTransport,reference_limit AS referenceLimit,resolution,credential FROM image_generation_service WHERE singleton=1',
      )
      .get()!;
    return {
      revision: Number(row.revision),
      enabled: !!row.enabled,
      protocol: String(row.protocol) as ImageServiceRecord['protocol'],
      endpoint: String(row.endpoint),
      model: String(row.model),
      references: row.refs as ImageServiceRecord['references'],
      editTransport: String(row.editTransport) as ImageServiceRecord['editTransport'],
      referenceLimit: row.referenceLimit == null ? null : Number(row.referenceLimit),
      resolution: String(row.resolution) as ImageServiceRecord['resolution'],
      credential: row.credential as string | null,
    };
  }
  return {
    getImageService,
    saveImageService(input) {
      const old = getImageService();
      const key = input.credential ?? (old.endpoint === input.endpoint ? old.credential : null);
      if (input.enabled && !key) throw new Error('image-key-required');
      const protocol = input.protocol ?? 'openai-images';
      const editTransport = input.editTransport ?? 'auto';
      const referenceLimit = input.referenceLimit ?? null;
      const resolution = input.resolution ?? 'auto';
      if (
        !db
          .prepare(
            'UPDATE image_generation_service SET revision=revision+1, enabled=?,protocol=?,endpoint=?,model=?,reference_mode=?,edit_transport=?,reference_limit=?,resolution=?,credential=? WHERE singleton=1 AND revision=?',
          )
          .run(
            Number(input.enabled),
            protocol,
            input.endpoint,
            input.model,
            input.references,
            editTransport,
            referenceLimit,
            resolution,
            key,
            input.expectedRevision,
          ).changes
      )
        throw new Error('image-config-changed');
      return getImageService();
    },
    beginImageDispatch({ executionId, revision }) {
      const result = db
        .prepare(
          `INSERT INTO image_generation_dispatch SELECT t.execution_id,s.revision,s.endpoint,s.model,'pending',?
        FROM image_generation_service s, tool_executions t JOIN runs r ON r.run_id=t.run_id
        WHERE s.revision=? AND s.enabled=1 AND s.credential IS NOT NULL AND t.execution_id=? AND t.name='GenerateImage' AND t.status='running' AND r.status='running'
        ON CONFLICT(execution_id) DO NOTHING`,
        )
        .run(Date.now(), revision, executionId);
      return result.changes > 0;
    },
    recordImageResponse({ executionId, rejected, detail }) {
      transact(() => {
        if (rejected)
          db.prepare(
            "UPDATE image_generation_dispatch SET status='failed' WHERE execution_id=? AND status='pending'",
          ).run(executionId);
        if (detail)
          db.prepare(
            "UPDATE tool_executions SET error_message=? WHERE execution_id=? AND name='GenerateImage' AND status='running'",
          ).run(detail, executionId);
      });
    },
    getImageDispatchStatus(id) {
      return (
        (db.prepare('SELECT status FROM image_generation_dispatch WHERE execution_id=?').get(id)
          ?.status as 'pending' | 'completed' | 'failed' | undefined) ?? null
      );
    },
    resolveGenerationReference({ sessionId, messageId, reference, preview }) {
      const [kind, id] = reference.split(':');
      if (!id) return null;
      if (kind === 'attachment' && !preview) {
        const row = db
          .prepare(
            `SELECT a.image_json AS image FROM message_attachments a JOIN messages m ON m.message_id=a.message_id
          JOIN messages anchor ON anchor.message_id=? AND anchor.session_id=m.session_id
          WHERE a.attachment_id=? AND a.state='bound' AND a.kind='image' AND a.session_id=? AND m.session_id=? AND m.sequence<=anchor.sequence AND ${modelMessagePredicate(db, 'm')}`,
          )
          .get(messageId, id, sessionId, sessionId);
        return row?.image ? imageReadResultSchema.parse(JSON.parse(String(row.image))) : null;
      }
      if (kind !== 'generated') return null;
      const row = db
        .prepare(
          `SELECT t.result_json AS result FROM tool_executions t JOIN message_parts p ON p.tool_execution_id=t.execution_id
        JOIN messages m ON m.message_id=p.message_id JOIN messages anchor ON anchor.message_id=? AND anchor.session_id=m.session_id
        WHERE t.execution_id=? AND t.name='GenerateImage' AND t.status='succeeded' AND m.session_id=? AND m.sequence<=anchor.sequence AND ${modelMessagePredicate(db, 'm')}
          AND (?=0 OR m.message_id=anchor.message_id)
          AND (?=0 OR (
            anchor.role='assistant' AND ${modelMessagePredicate(db, 'anchor')}
            AND EXISTS (SELECT 1 FROM sessions s WHERE s.session_id=anchor.session_id AND s.conversation_mode='chat')
          ))`,
        )
        .get(
          messageId,
          id,
          sessionId,
          Number(preview === 'gallery'),
          Number(preview === 'message'),
        );
      if (!row?.result) return null;
      if (preview === 'message') {
        const parts = db
          .prepare("SELECT content FROM message_parts WHERE message_id=? AND kind='text'")
          .all(messageId);
        if (!parts.some((part) => generatedImageSources(String(part.content)).includes(reference)))
          return null;
      }
      return generatedImageResult.parse(JSON.parse(String(row.result))).image;
    },
  };
}
export function confirmGeneratedImage(db: DatabaseSync, id: string, imageId: string) {
  if (
    id !== imageId ||
    !db
      .prepare(
        "UPDATE image_generation_dispatch SET status='completed' WHERE execution_id=? AND status='pending'",
      )
      .run(id).changes
  )
    throw new Error('image-result-conflict');
}
export function settleGeneratedImages(db: DatabaseSync, runId: string) {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='image_generation_dispatch'").get())
    return;
  recoverStagedGeneratedImages(db, runId);
  db.prepare(
    `UPDATE tool_executions SET status='unknown',error_code='image-result-unknown',finished_at=? WHERE run_id=? AND name='GenerateImage' AND status='running' AND EXISTS(SELECT 1 FROM image_generation_dispatch d WHERE d.execution_id=tool_executions.execution_id AND d.status='pending')`,
  ).run(Date.now(), runId);
  db.prepare(
    `UPDATE tool_executions SET status=CASE WHEN EXISTS(SELECT 1 FROM image_generation_dispatch d WHERE d.execution_id=tool_executions.execution_id) THEN 'failed' ELSE 'cancelled' END,
      error_code=CASE WHEN EXISTS(SELECT 1 FROM image_generation_dispatch d WHERE d.execution_id=tool_executions.execution_id) THEN 'image-provider-rejected' ELSE 'image-cancelled' END,finished_at=?
      WHERE run_id=? AND name='GenerateImage' AND status IN ('input-streaming','queued','running') AND NOT EXISTS(SELECT 1 FROM image_generation_dispatch d WHERE d.execution_id=tool_executions.execution_id AND d.status!='failed')`,
  ).run(Date.now(), runId);
}
