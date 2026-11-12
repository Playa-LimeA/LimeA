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
  const branches = () =>
    Boolean(
      db
        .prepare("SELECT 1 FROM sqlite_schema WHERE name='conversation_branch_image_omissions'")
        .get(),
    );
  return {
    listImageOmissions(sessionId) {
      const session = id.parse(sessionId);
      return db
        .prepare(
          branches()
            ? 'SELECT execution_id FROM image_context_omissions WHERE session_id=? UNION SELECT execution_id FROM conversation_branch_image_omissions WHERE session_id=?'
            : 'SELECT execution_id FROM image_context_omissions WHERE session_id=?',
        )
        .all(...(branches() ? [session, session] : [session]))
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
              'SELECT t.name,t.status,t.run_id,r.session_id FROM tool_executions t JOIN runs r ON r.run_id=t.run_id WHERE execution_id=?',
            )
            .get(executionId);
          // 分支继承的图片仍归属最初运行；省略状态记在分支自己的表中，不改动来源会话。
          const inherited =
            tool?.['session_id'] !== run['session_id'] &&
            branches() &&
            Boolean(
              db
                .prepare(
                  'SELECT 1 FROM conversation_branch_runs WHERE session_id=? AND source_run_id=?',
                )
                .get(run['session_id']!, tool?.['run_id'] ?? null),
            );
          if (
            tool?.['name'] !== 'ReadImage' ||
            tool['status'] !== 'succeeded' ||
            (tool['session_id'] !== run['session_id'] && !inherited)
          )
            fail('image-reference-missing', '图片执行不属于本会话或尚未成功');
          if (inherited) {
            db.prepare(
              'INSERT OR IGNORE INTO conversation_branch_image_omissions(session_id,execution_id,omitted_by_run_id,created_at) VALUES (?,?,?,?)',
            ).run(run['session_id']!, executionId, input.runId, Date.now());
            continue;
          }
          db.prepare(
            "INSERT OR IGNORE INTO image_context_omissions(execution_id,session_id,omitted_by_run_id,reason,created_at) VALUES (?,?,?,'request-budget',?)",
          ).run(executionId, run['session_id']!, input.runId, Date.now());
        }
      });
    },
  };
}
