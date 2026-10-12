import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { z } from 'zod';
import type {
  MessageRecord,
  MessageSummary,
  RunRecord,
  SessionSummary,
  SyncConversationStore,
} from '../../application/ports/conversation-store.ts';
import { fail } from './errors.ts';

const id = z.string().min(1).max(128);
const timestamp = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const content = z
  .string()
  .refine((text) => Buffer.byteLength(text, 'utf8') <= 1_048_576, '单条消息超过 1 MiB');
const pageSize = z.number().int().min(1).max(100).default(50);
const sessionInput = z.object({ sessionId: id, title: z.string().max(256) }).strict();
const runInput = z
  .object({
    sessionId: id,
    runId: id,
    requestKey: id,
    inputMessageId: id,
    outputMessageId: id,
    content,
    modelRef: z.string().min(1).max(256).optional(),
  })
  .strict();
const outputInput = z
  .object({
    runId: id,
    revision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    content,
  })
  .strict();
const finishInput = outputInput.extend({
  status: z.enum(['completed', 'cancelled', 'failed']),
  errorCode: z.string().min(1).max(128).optional(),
});
const sessionPage = z
  .object({
    limit: pageSize,
    before: z.object({ updatedAt: timestamp, sessionId: id }).strict().optional(),
  })
  .strict();
const messagePage = z
  .object({
    sessionId: id,
    limit: pageSize,
    before: z
      .object({ sequence: z.number().int().positive().max(Number.MAX_SAFE_INTEGER), messageId: id })
      .strict()
      .optional(),
  })
  .strict();

const SESSION =
  'session_id AS sessionId, title, preview, created_at AS createdAt, updated_at AS updatedAt';
const RUN =
  'run_id AS runId, session_id AS sessionId, request_key AS requestKey, input_message_id AS inputMessageId, output_message_id AS outputMessageId, model_ref AS modelRef, status, started_at AS startedAt, finished_at AS finishedAt, error_code AS errorCode';
const MESSAGE =
  'message_id AS messageId, session_id AS sessionId, run_id AS runId, sequence, role, status, revision, substr(content, 1, 160) AS preview, length(content) AS contentLength, created_at AS createdAt, updated_at AS updatedAt';

export function transaction<T>(db: DatabaseSync, action: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const value = action();
    db.exec('COMMIT');
    return value;
  } catch (error) {
    // 回滚失败保留原始错误作为 cause，避免覆盖首因。
    try {
      if (db.isTransaction) db.exec('ROLLBACK');
    } catch (rollbackError) {
      // eslint-disable-next-line preserve-caught-error -- 事务首因是 cause；当前回滚错误保留在 errors 中
      throw new AggregateError([error, rollbackError], '事务失败且回滚失败', { cause: error });
    }
    throw error;
  }
}

export function createRepositories(
  db: DatabaseSync,
): SyncConversationStore & { interruptRuns(reason: string): number } {
  const one = <T>(sql: string, ...args: SQLInputValue[]): T | null =>
    (db.prepare(sql).get(...args) as unknown as T | undefined) ?? null;
  const getSession = (sessionId: string): SessionSummary | null =>
    one(`SELECT ${SESSION} FROM sessions WHERE session_id = ?`, id.parse(sessionId));
  const getRun = (runId: string): RunRecord | null =>
    one(`SELECT ${RUN} FROM runs WHERE run_id = ?`, id.parse(runId));
  const getMessage = (messageId: string): MessageRecord | null =>
    one(`SELECT ${MESSAGE}, content FROM messages WHERE message_id = ?`, id.parse(messageId));
  const requireRun = (runId: string): RunRecord =>
    getRun(runId) ?? fail('run-missing', '运行不存在');
  const touchSession = (sessionId: string, preview: string, now: number): void => {
    db.prepare(
      'UPDATE sessions SET preview = ?, updated_at = max(updated_at, ?) WHERE session_id = ?',
    ).run(preview.slice(0, 160), now, sessionId);
  };

  const save = (run: RunRecord, revision: number, text: string): void => {
    const previous = getMessage(run.outputMessageId)!;
    if (
      revision < previous.revision ||
      (revision === previous.revision && text !== previous.content)
    )
      fail('output-revision-conflict', '输出版本过期或重复版本内容不一致');
    if (revision === previous.revision) return;
    db.prepare(
      'UPDATE messages SET content = ?, revision = ?, updated_at = ? WHERE message_id = ?',
    ).run(text, revision, Date.now(), run.outputMessageId);
  };

  return {
    getSession,
    getRun,
    getMessage,
    createSession(value) {
      const input = sessionInput.parse(value);
      return transaction(db, () => {
        const previous = getSession(input.sessionId);
        if (previous) {
          if (previous.title !== input.title) fail('session-conflict', '会话标识已用于不同内容');
          return previous;
        }
        const now = Date.now();
        db.prepare(
          'INSERT INTO sessions(session_id, title, created_at, updated_at) VALUES (?, ?, ?, ?)',
        ).run(input.sessionId, input.title, now, now);
        return getSession(input.sessionId)!;
      });
    },
    listSessions(value) {
      const input = sessionPage.parse(value);
      const cursor = input.before;
      const rows = db
        .prepare(
          `SELECT ${SESSION} FROM sessions ${cursor ? 'WHERE (updated_at, session_id) < (?, ?)' : ''} ORDER BY updated_at DESC, session_id DESC LIMIT ?`,
        )
        .all(
          ...(cursor ? [cursor.updatedAt, cursor.sessionId] : []),
          input.limit + 1,
        ) as unknown as SessionSummary[];
      const more = rows.length > input.limit;
      const items = rows.slice(0, input.limit);
      const last = items.at(-1);
      return {
        items,
        nextCursor: more && last ? { updatedAt: last.updatedAt, sessionId: last.sessionId } : null,
      };
    },
    beginRun(value) {
      const input = runInput.parse(value);
      if (input.inputMessageId === input.outputMessageId)
        fail('message-id-conflict', '输入与输出消息必须使用不同标识');
      return transaction(db, () => {
        const previous = one<RunRecord>(
          `SELECT ${RUN} FROM runs WHERE session_id = ? AND request_key = ?`,
          input.sessionId,
          input.requestKey,
        );
        if (previous) {
          if (
            getMessage(previous.inputMessageId)!.content !== input.content ||
            previous.modelRef !== (input.modelRef ?? null)
          )
            fail('request-key-conflict', '重复请求的内容或模型选择不一致');
          return previous;
        }
        const session = db
          .prepare('SELECT next_sequence FROM sessions WHERE session_id = ?')
          .get(input.sessionId);
        if (!session) fail('session-missing', '会话不存在');
        const sequence = Number(session['next_sequence']);
        if (!Number.isSafeInteger(sequence + 2)) fail('sequence-exhausted', '会话序号超出安全范围');
        if (
          db
            .prepare("SELECT 1 FROM runs WHERE session_id = ? AND status = 'running'")
            .get(input.sessionId)
        )
          fail('session-busy', '会话已有运行中的请求');
        const now = Date.now();
        db.prepare(
          'INSERT INTO runs(run_id, session_id, request_key, input_message_id, output_message_id, model_ref, status, started_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        ).run(
          input.runId,
          input.sessionId,
          input.requestKey,
          input.inputMessageId,
          input.outputMessageId,
          input.modelRef ?? null,
          'running',
          now,
        );
        const insert = db.prepare(
          'INSERT INTO messages(message_id, session_id, run_id, sequence, role, status, content, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        );
        insert.run(
          input.inputMessageId,
          input.sessionId,
          input.runId,
          sequence,
          'user',
          'complete',
          input.content,
          now,
          now,
        );
        insert.run(
          input.outputMessageId,
          input.sessionId,
          input.runId,
          sequence + 1,
          'assistant',
          'partial',
          '',
          now,
          now,
        );
        db.prepare(
          'UPDATE sessions SET next_sequence = next_sequence + 2 WHERE session_id = ?',
        ).run(input.sessionId);
        touchSession(input.sessionId, input.content, now);
        return requireRun(input.runId);
      });
    },
    saveOutput(value) {
      const input = outputInput.parse(value);
      return transaction(db, () => {
        const run = requireRun(input.runId);
        if (run.status !== 'running') fail('run-finished', '运行已结束');
        save(run, input.revision, input.content);
        const message = getMessage(run.outputMessageId)!;
        touchSession(run.sessionId, input.content, message.updatedAt);
        const { content: _body, ...summary } = message;
        return summary;
      });
    },
    finishRun(value) {
      const input = finishInput.parse(value);
      return transaction(db, () => {
        const run = requireRun(input.runId);
        const previous = getMessage(run.outputMessageId)!;
        if (run.status !== 'running') {
          if (
            run.status === input.status &&
            previous.revision === input.revision &&
            previous.content === input.content &&
            run.errorCode === (input.errorCode ?? null)
          )
            return run;
          fail('run-finished', '运行已结束，不能改写终态');
        }
        save(run, input.revision, input.content);
        const now = Date.now();
        db.prepare('UPDATE messages SET status = ?, updated_at = ? WHERE message_id = ?').run(
          input.status === 'completed' ? 'complete' : 'interrupted',
          now,
          run.outputMessageId,
        );
        db.prepare(
          'UPDATE runs SET status = ?, finished_at = ?, error_code = ? WHERE run_id = ?',
        ).run(input.status, now, input.errorCode ?? null, input.runId);
        touchSession(run.sessionId, input.content, now);
        return requireRun(input.runId);
      });
    },
    listMessages(value) {
      const input = messagePage.parse(value);
      const cursor = input.before;
      const rows = db
        .prepare(
          `SELECT ${MESSAGE} FROM messages WHERE session_id = ? ${cursor ? 'AND (sequence, message_id) < (?, ?)' : ''} ORDER BY sequence DESC, message_id DESC LIMIT ?`,
        )
        .all(
          input.sessionId,
          ...(cursor ? [cursor.sequence, cursor.messageId] : []),
          input.limit + 1,
        ) as unknown as MessageSummary[];
      const more = rows.length > input.limit;
      const items = rows.slice(0, input.limit);
      const last = items.at(-1);
      return {
        items: items.reverse(),
        nextCursor: more && last ? { sequence: last.sequence, messageId: last.messageId } : null,
      };
    },
    interruptRuns(reason) {
      return transaction(db, () => {
        const now = Date.now();
        db.prepare(
          "UPDATE messages SET status = 'interrupted', updated_at = ? WHERE message_id IN (SELECT output_message_id FROM runs WHERE status = 'running')",
        ).run(now);
        return Number(
          db
            .prepare(
              "UPDATE runs SET status = 'interrupted', finished_at = ?, error_code = ? WHERE status = 'running'",
            )
            .run(now, reason).changes,
        );
      });
    },
  };
}
