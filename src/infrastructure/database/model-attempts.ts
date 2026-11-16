import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { ModelAttemptStore } from '../../harness/ports/model-attempt-store.ts';
import type { ChatMessagePart } from '../../shared/contracts/chat.ts';
import {
  modelAttemptSchema,
  modelRetryStateSchema,
  type ModelAttempt,
  type ModelRetryState,
} from '../../shared/contracts/model-attempts.ts';
import { fail } from './errors.ts';
import { messagePartsSchema, writeMessageParts } from './message-parts.ts';

const id = z.string().min(1).max(128);
const ownerSchema = z.object({ sessionId: id, runId: id }).strict();
const lookupSchema = z.object({ sessionId: id, attemptId: id }).strict();
type Row = { payload: string; response_body: string | null; body_cleared_at: number | null };

export function createModelAttemptRepositories(
  db: DatabaseSync,
  transact: <T>(action: () => T) => T,
) {
  const available = Boolean(
    db.prepare("SELECT 1 FROM sqlite_schema WHERE name='model_attempts'").get(),
  );
  // 用量统计依赖 0021 迁移新增的标量列；旧库未升级时只写 payload，不写这些列。
  const usageColumnsAvailable = db
    .prepare('PRAGMA table_info(model_attempts)')
    .all()
    .some((column) => column['name'] === 'started_at');
  const readAttempt = (attemptId: string): ModelAttempt | null => {
    if (!available) return null;
    const row = db
      .prepare(
        'SELECT payload,response_body,body_cleared_at FROM model_attempts WHERE attempt_id=?',
      )
      .get(attemptId) as Row | undefined;
    if (!row) return null;
    // 旧数据没有用量记录，读取时补默认值。
    const raw = JSON.parse(row.payload) as Record<string, unknown>;
    const value = modelAttemptSchema.parse({ ...raw, usage: raw.usage ?? null });
    value.response.body = row.response_body;
    value.response.bodyClearedAt = row.body_cleared_at;
    return value;
  };
  const getState = (runId: string): ModelRetryState | null => {
    if (!available) return null;
    const row = db.prepare('SELECT payload FROM model_retry_states WHERE run_id=?').get(runId);
    return row ? modelRetryStateSchema.parse(JSON.parse(String(row['payload']))) : null;
  };
  const assertActive = (runId: string, sessionId?: string) => {
    if (!available) fail('model-attempts-unavailable', '模型尝试记录不可用');
    const run = db.prepare('SELECT status,session_id FROM runs WHERE run_id=?').get(runId);
    if (!run || (sessionId !== undefined && run['session_id'] !== sessionId))
      fail('run-missing', '运行不存在');
    if (run['status'] !== 'running') fail('run-finished', '运行已结束');
  };
  const saveAttempt = (value: ModelAttempt): ModelAttempt => {
    const input = modelAttemptSchema.parse(value);
    assertActive(input.runId, input.sessionId);
    const previous = readAttempt(input.attemptId);
    if (previous) {
      for (const key of [
        'runId',
        'sessionId',
        'stepId',
        'stepOrdinal',
        'attempt',
        'maxAttempts',
        'providerId',
        'providerName',
        'modelId',
        'modelName',
        'protocol',
        'startedAt',
        'reasoningRecoveryAllowed',
      ] as const)
        if (input[key] !== previous[key]) fail('attempt-conflict', '请求尝试身份不能变更');
      if (previous.status !== 'requesting') {
        if (JSON.stringify(input) === JSON.stringify(previous)) return previous;
        fail('attempt-finished', '请求尝试已结束');
      }
      if (previous.outputCommitted && !input.outputCommitted)
        fail('attempt-conflict', '内容提交边界不能回退');
      if (previous.outputKind === 'other' && input.outputKind !== 'other')
        fail('attempt-conflict', '非思考输出不能退回思考');
    } else {
      if (input.status !== 'requesting' || input.finishedAt !== null || input.outputCommitted)
        fail('attempt-conflict', '必须先保存请求尝试意图');
      const last = db
        .prepare(
          'SELECT step_id,step_ordinal,attempt,status FROM model_attempts WHERE run_id=? ORDER BY step_ordinal DESC,attempt DESC LIMIT 1',
        )
        .get(input.runId);
      if (last) {
        if (last['status'] === 'requesting') fail('attempt-conflict', '上一请求尚未结束');
        const sameStep = input.stepOrdinal === last['step_ordinal'];
        if (
          sameStep
            ? input.stepId !== last['step_id'] || input.attempt !== Number(last['attempt']) + 1
            : input.stepOrdinal !== Number(last['step_ordinal']) + 1 || input.attempt !== 1
        )
          fail('attempt-conflict', '请求尝试次序无效');
      } else if (input.attempt !== 1 || input.stepOrdinal !== 0)
        fail('attempt-conflict', '首次请求尝试次序无效');
    }
    if (
      (input.status === 'requesting') !== (input.finishedAt === null) ||
      (input.finishedAt !== null && input.finishedAt < input.startedAt)
    )
      fail('attempt-conflict', '请求尝试时间无效');
    const payload = JSON.stringify({ ...input, response: { ...input.response, body: null } });
    if (usageColumnsAvailable) {
      const usage = input.usage;
      db.prepare(
        `INSERT INTO model_attempts(attempt_id,run_id,step_id,step_ordinal,attempt,status,finished_at,payload,response_body,body_cleared_at,started_at,model_id,input_tokens,output_tokens,reasoning_tokens,cache_read_tokens,cache_write_tokens,total_tokens)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(attempt_id) DO UPDATE SET status=excluded.status,finished_at=excluded.finished_at,payload=excluded.payload,response_body=excluded.response_body,body_cleared_at=excluded.body_cleared_at,started_at=excluded.started_at,model_id=excluded.model_id,input_tokens=excluded.input_tokens,output_tokens=excluded.output_tokens,reasoning_tokens=excluded.reasoning_tokens,cache_read_tokens=excluded.cache_read_tokens,cache_write_tokens=excluded.cache_write_tokens,total_tokens=excluded.total_tokens`,
      ).run(
        input.attemptId,
        input.runId,
        input.stepId,
        input.stepOrdinal,
        input.attempt,
        input.status,
        input.finishedAt,
        payload,
        input.response.body,
        input.response.bodyClearedAt,
        input.startedAt,
        input.modelId,
        usage?.inputTokens ?? null,
        usage?.outputTokens ?? null,
        usage?.reasoningTokens ?? null,
        usage?.cacheReadTokens ?? null,
        usage?.cacheWriteTokens ?? null,
        usage?.totalTokens ?? null,
      );
    } else
      db.prepare(
        `INSERT INTO model_attempts(attempt_id,run_id,step_id,step_ordinal,attempt,status,finished_at,payload,response_body,body_cleared_at)
      VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(attempt_id) DO UPDATE SET status=excluded.status,finished_at=excluded.finished_at,payload=excluded.payload,response_body=excluded.response_body,body_cleared_at=excluded.body_cleared_at`,
      ).run(
        input.attemptId,
        input.runId,
        input.stepId,
        input.stepOrdinal,
        input.attempt,
        input.status,
        input.finishedAt,
        payload,
        input.response.body,
        input.response.bodyClearedAt,
      );
    return readAttempt(input.attemptId)!;
  };
  const methods: {
    [K in keyof ModelAttemptStore]: (
      ...args: Parameters<ModelAttemptStore[K]>
    ) => Awaited<ReturnType<ModelAttemptStore[K]>>;
  } = {
    saveModelAttempt: (value) => transact(() => saveAttempt(value)),
    recoverModelAttempt(value) {
      const input = z
        .object({
          runId: id,
          attemptId: id,
          revision: z.number().int().positive(),
          parts: messagePartsSchema,
          retryState: modelRetryStateSchema.omit({ revision: true }),
        })
        .strict()
        .parse(value);
      return transact(() => {
        assertActive(input.runId);
        const attempt = readAttempt(input.attemptId);
        const previous = getState(input.runId);
        const next = input.retryState;
        if (
          !attempt ||
          attempt.runId !== input.runId ||
          attempt.status !== 'failed' ||
          !attempt.failure?.retryable ||
          !attempt.reasoningRecoveryAllowed ||
          !attempt.outputCommitted ||
          attempt.outputKind !== 'reasoning' ||
          attempt.attempt >= (attempt.maxAttempts ?? 3) ||
          previous?.attemptId !== attempt.attemptId ||
          previous.state !== 'requesting' ||
          previous.stopReason !== null ||
          next.runId !== attempt.runId ||
          next.stepId !== attempt.stepId ||
          next.attemptId !== attempt.attemptId ||
          next.attempt !== attempt.attempt ||
          next.maxAttempts !== attempt.maxAttempts ||
          next.state !== 'waiting' ||
          next.stopReason !== null ||
          next.nextAttemptAt === null ||
          next.category !== attempt.failure.category ||
          next.statusCode !== attempt.response.statusCode
        )
          fail('attempt-conflict', '思考恢复条件不成立');
        const run = db
          .prepare('SELECT output_message_id FROM runs WHERE run_id=?')
          .get(input.runId)!;
        const messageId = String(run['output_message_id']);
        const own = input.parts.filter((part) => part.attemptId === input.attemptId);
        if (
          !own.length ||
          own.some(
            (part) =>
              part.kind !== 'reasoning' ||
              !['complete', 'failed'].includes(part.state) ||
              part.recoveryExcluded,
          ) ||
          db
            .prepare(
              "SELECT 1 FROM tool_executions WHERE run_id=? AND (step_id=? OR status IN ('input-streaming','queued','running','unknown'))",
            )
            .get(input.runId, attempt!.stepId)
        )
          fail('attempt-conflict', '思考恢复不能包含工具意图或未决执行');
        writeMessageParts(db, messageId, input.revision, input.parts as ChatMessagePart[]);
        db.prepare(
          'INSERT INTO model_attempt_recoveries(attempt_id,run_id,message_id,checkpoint_revision,created_at) VALUES(?,?,?,?,?)',
        ).run(input.attemptId, input.runId, messageId, input.revision, Date.now());
        const result = { ...next, revision: previous!.revision + 1 };
        db.prepare('UPDATE model_retry_states SET payload=?,revision=? WHERE run_id=?').run(
          JSON.stringify(result),
          result.revision,
          input.runId,
        );
        return result;
      });
    },
    saveModelRetryState(value) {
      const input = modelRetryStateSchema.parse({ ...value, revision: 0 });
      return transact(() => {
        assertActive(input.runId);
        const attempt = readAttempt(input.attemptId);
        if (
          !attempt ||
          attempt.runId !== input.runId ||
          attempt.stepId !== input.stepId ||
          attempt.attempt !== input.attempt
        )
          fail('attempt-conflict', '重试状态关联无效');
        const previous = getState(input.runId);
        if (previous && attempt.stepOrdinal < (readAttempt(previous.attemptId)?.stepOrdinal ?? 0))
          fail('attempt-conflict', '旧步骤不能改写当前状态');
        if (previous?.stepId === input.stepId && input.attempt < previous.attempt)
          fail('attempt-conflict', '旧请求不能改写当前状态');
        if (
          previous?.stepId === input.stepId &&
          previous.state === 'completed' &&
          (input.state !== 'completed' || input.attemptId !== previous.attemptId)
        )
          fail('attempt-finished', '已完成步骤不能重新请求');
        if (
          previous?.stepId === input.stepId &&
          previous.stopReason !== null &&
          previous.state !== 'waiting'
        )
          fail('attempt-finished', '尝试序列已经结束');
        const result = { ...input, revision: (previous?.revision ?? 0) + 1 };
        db.prepare(
          `INSERT INTO model_retry_states(run_id,step_id,attempt_id,revision,payload) VALUES(?,?,?,?,?)
          ON CONFLICT(run_id) DO UPDATE SET step_id=excluded.step_id,attempt_id=excluded.attempt_id,revision=excluded.revision,payload=excluded.payload`,
        ).run(
          result.runId,
          result.stepId,
          result.attemptId,
          result.revision,
          JSON.stringify(result),
        );
        return result;
      });
    },
    getModelRetryState: (value) => getState(id.parse(value)),
    listModelAttempts(value) {
      const input = ownerSchema.parse(value);
      const run = db.prepare('SELECT session_id FROM runs WHERE run_id=?').get(input.runId);
      if (!run || run['session_id'] !== input.sessionId) fail('run-missing', '运行不存在');
      if (!available) return [];
      return db
        .prepare(
          'SELECT attempt_id FROM model_attempts WHERE run_id=? ORDER BY step_ordinal,attempt',
        )
        .all(input.runId)
        .map((row) => {
          const attempt = readAttempt(String(row['attempt_id']))!;
          const { body: _body, ...response } = attempt.response;
          return { ...attempt, response };
        });
    },
    getSessionCacheUsage(value) {
      const input = z.object({ sessionId: id }).strict().parse(value);
      if (!available || !usageColumnsAvailable) return null;
      // 按模型分组：从未报告过正数缓存读写的模型（未开缓存或不上报的渠道）不进分母。
      const rows = db
        .prepare(
          `SELECT sum(coalesce(a.input_tokens,0)) input_tokens,
            sum(coalesce(a.cache_read_tokens,0)) cache_read_tokens,
            sum(coalesce(a.cache_write_tokens,0)) cache_write_tokens
          FROM model_attempts a JOIN runs r ON r.run_id=a.run_id
          WHERE r.session_id=? AND a.status='succeeded'
          GROUP BY a.model_id`,
        )
        .all(input.sessionId)
        .filter((row) => Number(row['cache_read_tokens']) + Number(row['cache_write_tokens']) > 0);
      if (!rows.length) return null;
      const sum = (column: string) => rows.reduce((total, row) => total + Number(row[column]), 0);
      return {
        inputTokens: sum('input_tokens'),
        cacheReadTokens: sum('cache_read_tokens'),
        cacheWriteTokens: sum('cache_write_tokens'),
      };
    },
    getModelAttempt(value) {
      const input = lookupSchema.parse(value);
      const attempt = readAttempt(input.attemptId);
      return attempt?.sessionId === input.sessionId ? attempt : null;
    },
    pruneModelAttemptBodies(value) {
      const input = z
        .object({
          now: z.number().int().nonnegative(),
          limit: z.number().int().min(1).max(100).default(100),
        })
        .strict()
        .parse(value);
      if (!available) return 0;
      return transact(() => {
        const rows = db
          .prepare(
            `WITH bodies AS (
          SELECT attempt_id,run_id,finished_at,row_number() OVER(ORDER BY finished_at DESC,attempt_id DESC) AS position
          FROM model_attempts WHERE response_body IS NOT NULL AND finished_at IS NOT NULL AND status<>'requesting'
        ) SELECT b.attempt_id FROM bodies b JOIN runs r ON r.run_id=b.run_id
          WHERE r.status<>'running' AND (b.finished_at<? OR b.position>1000)
          AND NOT EXISTS(SELECT 1 FROM model_retry_states s WHERE s.run_id=b.run_id AND json_extract(s.payload,'$.state') IN ('requesting','waiting'))
          ORDER BY b.finished_at,b.attempt_id LIMIT ?`,
          )
          .all(input.now - 30 * 24 * 60 * 60 * 1000, input.limit);
        for (const row of rows)
          db.prepare(
            'UPDATE model_attempts SET response_body=NULL,body_cleared_at=? WHERE attempt_id=?',
          ).run(input.now, String(row['attempt_id']));
        return rows.length;
      });
    },
  };
  return {
    ...methods,
    interruptModelAttempts(runId: string, now: number) {
      if (!available) return;
      const previous = getState(runId);
      if (previous && !['requesting', 'waiting'].includes(previous.state)) return;
      for (const row of db
        .prepare("SELECT attempt_id FROM model_attempts WHERE run_id=? AND status='requesting'")
        .all(runId)) {
        const attempt = readAttempt(String(row['attempt_id']))!;
        saveAttempt({
          ...attempt,
          status: 'interrupted',
          finishedAt: Math.max(now, attempt.startedAt),
        });
      }
      if (previous) {
        const next: ModelRetryState = {
          ...previous,
          state: 'interrupted',
          stopReason: 'interrupted',
          nextAttemptAt: null,
          revision: previous.revision + 1,
        };
        db.prepare('UPDATE model_retry_states SET payload=?,revision=? WHERE run_id=?').run(
          JSON.stringify(next),
          next.revision,
          runId,
        );
      }
    },
  };
}
