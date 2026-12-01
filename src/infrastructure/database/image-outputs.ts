import type { DatabaseSync } from 'node:sqlite';
import type {
  ImageOutputRecord,
  ImageOutputStore,
} from '../../application/ports/image-generation-store.ts';
import {
  generatedImageResult,
  imageOutputTargetSchema,
} from '../../shared/contracts/image-generation.ts';

export function createImageOutputRepositories(db: DatabaseSync): {
  [K in keyof ImageOutputStore]: (
    ...args: Parameters<ImageOutputStore[K]>
  ) => Awaited<ReturnType<ImageOutputStore[K]>>;
} {
  return {
    stageImageOutput({ executionId, target, image, sourceDigest }) {
      return (
        db
          .prepare(
            `INSERT INTO generated_image_outputs
          (execution_id,target_json,image_json,source_digest,status)
        SELECT t.execution_id,?,?,?,'ready' FROM tool_executions t
        JOIN runs r ON r.run_id=t.run_id
        JOIN image_generation_dispatch d ON d.execution_id=t.execution_id
        WHERE t.execution_id=? AND t.name='GenerateImage' AND t.status='running'
          AND r.status='running' AND r.workspace_root=? AND d.status='pending'
        ON CONFLICT(execution_id) DO NOTHING`,
          )
          .run(
            JSON.stringify(target),
            JSON.stringify(image),
            sourceDigest,
            executionId,
            target.root,
          ).changes > 0
      );
    },
    readImageOutput({ executionId, messageId, sessionId }) {
      const row = db
        .prepare(
          `SELECT o.target_json,o.source_digest,o.output_digest,o.status,o.error_code
        FROM generated_image_outputs o JOIN tool_executions t ON t.execution_id=o.execution_id
        JOIN runs r ON r.run_id=t.run_id
        WHERE o.execution_id=? AND r.session_id=? AND r.output_message_id=? AND t.status='succeeded'`,
        )
        .get(executionId, sessionId, messageId);
      return row
        ? {
            target: imageOutputTargetSchema.parse(JSON.parse(String(row.target_json))),
            sourceDigest: String(row.source_digest),
            status: row.status as ImageOutputRecord['status'],
            ...(typeof row.output_digest === 'string' ? { outputDigest: row.output_digest } : {}),
            ...(typeof row.error_code === 'string' ? { errorCode: row.error_code } : {}),
          }
        : null;
    },
    claimImageOutput(executionId, status) {
      return (
        db
          .prepare(
            "UPDATE generated_image_outputs SET status='writing',error_code=NULL WHERE execution_id=? AND status=?",
          )
          .run(executionId, status).changes > 0
      );
    },
    setImageOutputDigest(executionId, digest) {
      return (
        db
          .prepare(
            "UPDATE generated_image_outputs SET output_digest=? WHERE execution_id=? AND status='writing'",
          )
          .run(digest, executionId).changes > 0
      );
    },
    finishImageOutput({ executionId, from, status, errorCode }) {
      return (
        db
          .prepare(
            'UPDATE generated_image_outputs SET status=?,error_code=? WHERE execution_id=? AND status=?',
          )
          .run(status, errorCode ?? null, executionId, from).changes > 0
      );
    },
    imageOutputSourceRetained(executionId) {
      return Boolean(
        db
          .prepare("SELECT 1 FROM generated_image_outputs WHERE execution_id=? AND status<>'saved'")
          .get(executionId),
      );
    },
  };
}

function outputsAvailable(db: DatabaseSync) {
  return Boolean(
    db.prepare("SELECT 1 FROM sqlite_schema WHERE name='generated_image_outputs'").get(),
  );
}

/** No output is replayed on startup, including retries from runs already completed. */
export function recoverImageOutputs(db: DatabaseSync) {
  if (!outputsAvailable(db)) return;
  db.exec("UPDATE generated_image_outputs SET status='unknown' WHERE status='writing'");
}

/** A durable snapshot proves generation before the generic tool terminal is written. */
export function recoverStagedGeneratedImages(db: DatabaseSync, runId: string) {
  if (!outputsAvailable(db)) return;
  const rows = db
    .prepare(
      `SELECT o.* FROM generated_image_outputs o
      JOIN tool_executions t ON t.execution_id=o.execution_id
      JOIN image_generation_dispatch d ON d.execution_id=t.execution_id
      WHERE t.run_id=? AND t.status='running' AND d.status='pending'`,
    )
    .all(runId);
  for (const row of rows) {
    const status =
      row.status === 'saved'
        ? 'saved'
        : row.status === 'writing' || row.status === 'unknown'
          ? 'unknown'
          : 'failed';
    const result = generatedImageResult.parse({
      type: 'generated-image',
      image: JSON.parse(String(row.image_json)),
      output: {
        path: imageOutputTargetSchema.parse(JSON.parse(String(row.target_json))).path,
        status,
        ...(typeof row.error_code === 'string' ? { errorCode: row.error_code } : {}),
      },
    });
    db.prepare('UPDATE generated_image_outputs SET status=? WHERE execution_id=?').run(
      status,
      row.execution_id!,
    );
    db.prepare("UPDATE image_generation_dispatch SET status='completed' WHERE execution_id=?").run(
      row.execution_id!,
    );
    db.prepare(
      "UPDATE tool_executions SET status='succeeded',result_json=?,finished_at=?,error_code=NULL WHERE execution_id=?",
    ).run(JSON.stringify(result), Date.now(), row.execution_id!);
  }
}
