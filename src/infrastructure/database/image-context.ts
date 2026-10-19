import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { ImageContextStore } from '../../application/ports/image-context-store.ts';
import { imageReferenceIdSchema } from '../../shared/contracts/tools/image-read.ts';
import { fail } from './errors.ts';

const id = z.string().min(1).max(128);
export function createImageContextRepositories(
  db: DatabaseSync,
  transact: <T>(action: () => T) => T,
): {
  [K in keyof ImageContextStore]: (
    ...args: Parameters<ImageContextStore[K]>
  ) => Awaited<ReturnType<ImageContextStore[K]>>;
} {
  return {
    listImageOmissions(sessionId) {
      return db
        .prepare('SELECT execution_id FROM image_context_omissions WHERE session_id=?')
        .all(id.parse(sessionId))
        .map((row) => String(row['execution_id']));
    },
    omitImageOccurrences(value) {
      const input = z
        .object({
          runId: id,
          executionIds: z.array(imageReferenceIdSchema).min(1).max(1024),
        })
        .strict()
        .parse(value);
      transact(() => {
        const run = db
          .prepare('SELECT session_id,status FROM runs WHERE run_id=?')
          .get(input.runId);
        if (!run || run['status'] !== 'running') fail('run-finished', '运行已结束');
        for (const executionId of new Set(input.executionIds)) {
          const tool = db
            .prepare(
              'SELECT t.name,t.status,r.session_id FROM tool_executions t JOIN runs r ON r.run_id=t.run_id WHERE execution_id=?',
            )
            .get(executionId);
          if (
            tool?.['name'] !== 'ReadImage' ||
            tool['status'] !== 'succeeded' ||
            tool['session_id'] !== run['session_id']
          )
            fail('image-reference-missing', '图片执行不属于本会话或尚未成功');
          db.prepare(
            "INSERT OR IGNORE INTO image_context_omissions(execution_id,session_id,omitted_by_run_id,reason,created_at) VALUES (?,?,?,'request-budget',?)",
          ).run(executionId, run['session_id']!, input.runId, Date.now());
        }
      });
    },
  };
}
