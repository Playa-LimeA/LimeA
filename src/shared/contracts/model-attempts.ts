import { z } from 'zod';

export const MODEL_MAX_ATTEMPTS = 6;
export const MODEL_DEFAULT_ATTEMPTS = 3;
export const MODEL_STEP_TIMEOUT_MS = 60_000;
export const MODEL_IMAGE_STEP_TIMEOUT_MS = 180_000;
export const MODEL_RESPONSE_BODY_BYTES = 16 * 1024;
export const modelFailureCategorySchema = z.enum([
  'server',
  'rate-limit',
  'network',
  'timeout',
  'authentication',
  'quota',
  'invalid-request',
  'context-limit',
  'protocol',
  'tls',
  'unknown',
]);
export type ModelFailureCategory = z.infer<typeof modelFailureCategorySchema>;
export const modelFailureSchema = z
  .object({
    phase: z.enum(['configuration', 'connect', 'response', 'stream', 'parse']),
    category: modelFailureCategorySchema,
    retryable: z.boolean(),
    providerCode: z.string().max(256).nullable(),
    message: z.string().max(2048).nullable(),
    causeType: z.string().max(128).nullable().optional(),
    causeCode: z.string().max(256).nullable().optional(),
  })
  .strict();
export type ModelFailure = z.infer<typeof modelFailureSchema>;

/** 单次请求的 token 用量；各字段允许缺失，旧数据没有用量记录。 */
export const modelTokenUsageSchema = z
  .object({
    inputTokens: z.number().int().nonnegative().nullable(),
    outputTokens: z.number().int().nonnegative().nullable(),
    totalTokens: z.number().int().nonnegative().nullable(),
    reasoningTokens: z.number().int().nonnegative().nullable(),
    cacheReadTokens: z.number().int().nonnegative().nullable(),
    cacheWriteTokens: z.number().int().nonnegative().nullable(),
  })
  .strict();
export type ModelTokenUsage = z.infer<typeof modelTokenUsageSchema>;

/** 请求各部分的本地估算，仅保存数量，不保存请求内容。 */
export const contextBreakdownSchema = z
  .object({
    messages: z.number().int().nonnegative(),
    tools: z.number().int().nonnegative(),
    system: z.number().int().nonnegative(),
    skills: z.number().int().nonnegative(),
  })
  .strict();
export type ContextBreakdown = z.infer<typeof contextBreakdownSchema>;

const id = z.string().min(1).max(128);
const time = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export const modelResponseSchema = z
  .object({
    method: z.string().max(16).nullable(),
    url: z.string().max(4096).nullable(),
    statusCode: z.number().int().min(100).max(599).nullable(),
    requestId: z.string().max(256).nullable(),
    contentType: z.string().max(256).nullable(),
    retryAfterMs: z.number().finite().nonnegative().nullable(),
    respondedAt: time.nullable(),
    body: z
      .string()
      .refine((text) => new TextEncoder().encode(text).byteLength <= MODEL_RESPONSE_BODY_BYTES)
      .nullable(),
    bodyTruncated: z.boolean(),
    bodyOmitted: z.boolean(),
    bodyClearedAt: time.nullable(),
    bodySource: z.enum(['provider', 'client']).optional(),
  })
  .strict();
export type ModelResponse = z.infer<typeof modelResponseSchema>;
export const modelAttemptSchema = z
  .object({
    attemptId: id,
    runId: id,
    sessionId: id,
    stepId: id,
    stepOrdinal: z.number().int().min(0),
    attempt: z.number().int().min(1).max(MODEL_MAX_ATTEMPTS),
    maxAttempts: z.number().int().min(1).max(MODEL_MAX_ATTEMPTS).optional(),
    providerId: z.string().max(256),
    providerName: z.string().max(256),
    modelId: z.string().max(256),
    modelName: z.string().max(256),
    protocol: z.string().max(64),
    status: z.enum(['requesting', 'succeeded', 'failed', 'cancelled', 'timeout', 'interrupted']),
    startedAt: time,
    finishedAt: time.nullable(),
    outputCommitted: z.boolean(),
    outputKind: z.enum(['reasoning', 'other']).optional(),
    reasoningRecoveryAllowed: z.boolean().optional(),
    failure: modelFailureSchema.nullable(),
    response: modelResponseSchema,
    usage: modelTokenUsageSchema.nullable(),
    contextBreakdown: contextBreakdownSchema.optional(),
    /** Estimated size of request-only skill messages that are absent from later history. */
    skillPreloadTokens: z.number().int().nonnegative().optional(),
    maxOutputTokens: z.number().int().positive().nullable().optional(),
    finishReason: z.string().max(128).nullable().optional(),
    rawFinishReason: z.string().max(256).nullable().optional(),
  })
  .strict();
export type ModelAttempt = z.infer<typeof modelAttemptSchema>;
/**
 * 一个会话自己的主请求缓存用量，只含成功请求，且只含在该会话中报告过正数缓存读写的模型。
 * 没有这样的模型时为 null；侧聊、子代理、压缩和插件私有任务不在其中。
 */
export interface SessionCacheUsage {
  inputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}
export type ModelAttemptSummary = Omit<ModelAttempt, 'response'> & {
  response: Omit<ModelResponse, 'body'>;
};
export const modelRetryStateSchema = z
  .object({
    runId: id,
    stepId: id,
    attemptId: id,
    attempt: z.number().int().min(1).max(MODEL_MAX_ATTEMPTS),
    maxAttempts: z.number().int().min(1).max(MODEL_MAX_ATTEMPTS),
    state: z.enum([
      'requesting',
      'waiting',
      'completed',
      'failed',
      'cancelled',
      'timeout',
      'interrupted',
    ]),
    category: modelFailureCategorySchema.nullable(),
    statusCode: z.number().int().min(100).max(599).nullable(),
    stopReason: z
      .enum([
        'exhausted',
        'output-committed',
        'not-retryable',
        'wait-budget',
        'cancelled',
        'timeout',
        'interrupted',
      ])
      .nullable(),
    nextAttemptAt: time.nullable(),
    revision: z.number().int().nonnegative(),
  })
  .strict();
export type ModelRetryState = z.infer<typeof modelRetryStateSchema>;
export type SaveModelRetryState = Omit<ModelRetryState, 'revision'>;

export function emptyModelResponse(): ModelResponse {
  return {
    method: null,
    url: null,
    statusCode: null,
    requestId: null,
    contentType: null,
    retryAfterMs: null,
    respondedAt: null,
    body: null,
    bodyTruncated: false,
    bodyOmitted: false,
    bodyClearedAt: null,
  };
}
