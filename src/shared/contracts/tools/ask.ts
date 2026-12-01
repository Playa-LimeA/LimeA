import { z } from 'zod';

export const ASK_INPUT_MAX_BYTES = 256 * 1024;
export const ASK_RESULT_MAX_BYTES = 128 * 1024;
export const ASK_RECOMMENDATION_MARKERS = ['(Recommended)', '（推荐）'] as const;

export function normalizeAskOptionLabel(raw: string) {
  const text = raw.trim();
  const marker = ASK_RECOMMENDATION_MARKERS.find((suffix) =>
    text.toLowerCase().endsWith(suffix.toLowerCase()),
  );
  return {
    label: marker ? text.slice(0, -marker.length).trim() : text,
    recommended: marker !== undefined,
  };
}

const askIdSchema = z
  .string()
  .min(1)
  .max(64)
  .refine((value) => value.trim().length > 0);

export const askOptionSchema = z
  .object({
    label: z.string().min(1).max(200),
    description: z.string().max(400).optional(),
  })
  .strict();

export const askQuestionSchema = z
  .object({
    id: askIdSchema,
    question: z
      .string()
      .min(1)
      .max(1000)
      .refine((value) => value.trim().length > 0),
    header: z.string().max(40).optional(),
    type: z.enum(['single', 'multi', 'text']).default('single'),
    options: z.array(askOptionSchema).max(8).default([]),
  })
  .strict()
  .superRefine((question, ctx) => {
    if (question.type === 'text' ? question.options.length !== 0 : question.options.length < 2) {
      ctx.addIssue({
        code: 'custom',
        path: ['options'],
        message: '开放题不得带选项；选择题至少两个选项',
      });
    }
    const labels = new Set<string>();
    question.options.forEach((option, index) => {
      const { label } = normalizeAskOptionLabel(option.label);
      if (!label || labels.has(label)) {
        ctx.addIssue({
          code: 'custom',
          path: ['options', index, 'label'],
          message: '规范化后的选项标签必须非空且唯一',
        });
      }
      labels.add(label);
    });
  });

export const askInputSchema = z
  .object({
    questions: z.array(askQuestionSchema).min(1).max(4),
  })
  .strict()
  .superRefine((input, ctx) => {
    const ids = new Set<string>();
    input.questions.forEach((question, index) => {
      if (ids.has(question.id)) {
        ctx.addIssue({
          code: 'custom',
          path: ['questions', index, 'id'],
          message: '问题标识在本次调用内必须唯一',
        });
      }
      ids.add(question.id);
    });
  });

export const askAnswerSchema = z
  .object({
    id: askIdSchema,
    selected: z
      .array(z.string().min(1).max(200))
      .max(8)
      .refine((values) => new Set(values).size === values.length),
    custom: z
      .string()
      .min(1)
      .max(2000)
      .refine((value) => value.trim().length > 0)
      .optional(),
    // 补充说明：对所选选项或 custom 自由答案的附加文字，不代表单独答案。
    note: z
      .string()
      .min(1)
      .max(2000)
      .refine((value) => value.trim().length > 0)
      .optional(),
  })
  .strict();

const askAnswersSchema = z.array(askAnswerSchema).min(1).max(4);

export const teamWorkAskInputSchema = askInputSchema.safeExtend({
  roleAnswers: z.array(askAnswerSchema).max(4).optional(),
});
export const teamWorkAnswerInputSchema = z.object({ answers: askAnswersSchema }).strict();
export const teamWorkAnswerResultSchema = z
  .object({
    type: z.literal('team-work-answer'),
    status: z.enum(['answered', 'timeout', 'cancelled', 'expired']),
  })
  .strict();

export const askAnswerSourcesSchema = z
  .array(z.object({ id: askIdSchema, source: z.enum(['role', 'user']) }).strict())
  .min(1)
  .max(4);
export type AskAnswerSources = z.infer<typeof askAnswerSourcesSchema>;

export const askResultSchema = z
  .object({
    type: z.literal('ask-answer'),
    answers: z
      .array(askAnswerSchema)
      .max(4)
      .refine((answers) => new Set(answers.map((answer) => answer.id)).size === answers.length),
    source: z.enum(['user', 'timeout', 'team']),
    answerSources: askAnswerSourcesSchema.optional(),
  })
  .strict()
  .superRefine((result, ctx) => {
    if (result.source === 'timeout' && result.answers.length !== 0) {
      ctx.addIssue({ code: 'custom', path: ['answers'], message: '超时不得携带未提交草稿' });
    }
    if (result.source !== 'timeout' && result.answers.length === 0) {
      ctx.addIssue({ code: 'custom', path: ['answers'], message: '用户提交必须包含本批所有题目' });
    }
    if (
      result.source === 'team'
        ? result.answerSources?.length !== result.answers.length ||
          result.answers.some((answer, index) => result.answerSources?.[index]?.id !== answer.id)
        : result.answerSources !== undefined
    ) {
      ctx.addIssue({ code: 'custom', path: ['answerSources'], message: '答案来源必须逐题对应' });
    }
  });

export const ASK_ERROR_CODES = [
  'ask-invalid-input',
  'ask-onboarding-already-issued',
  'ask-cancelled',
  'ask-expired',
  'ask-answer-invalid',
  'ask-answer-conflict',
  'ask-io-failed',
] as const;
export type AskErrorCode = (typeof ASK_ERROR_CODES)[number];

export class AskError extends Error {
  readonly code: AskErrorCode;
  constructor(code: AskErrorCode, message: string = code) {
    super(message);
    this.name = 'AskError';
    this.code = code;
  }
}

export type AskInput = z.infer<typeof askInputSchema>;
export type TeamWorkAskInput = z.infer<typeof teamWorkAskInputSchema>;
export type AskAnswer = z.infer<typeof askAnswerSchema>;
export type AskResult = z.infer<typeof askResultSchema>;
export type AskQuestionView = Omit<AskInput['questions'][number], 'options'> & {
  options: { label: string; description?: string | undefined; recommended: boolean }[];
};
export type QuestionStatus = 'pending' | 'answered' | 'timeout' | 'expired' | 'cancelled';
export interface ToolQuestion {
  questionId: string;
  executionId: string;
  runId: string;
  sessionId: string;
  purpose: 'ask' | 'pop-quiz' | 'browser-assistance';
  review?: import('./pop-quiz.ts').PopQuizReview;
  questions: AskQuestionView[];
  timeoutMs: number | null;
  deadlineAt: number | null;
  remainingMs: number | null;
  status: QuestionStatus;
  answers: AskAnswer[] | null;
  delegatedTo?: { characterId: string; sessionId: string };
  relatedQuestionId?: string;
  answerSources?: AskAnswerSources;
  createdAt: number;
  decidedAt: number | null;
}
export const ASK_TIMEOUT_VALUES = [30000, 60000, 120000, 300000, 600000] as const;
export const askSettingsSchema = z
  .object({
    askAnswerTimeoutMs: z.union([
      z.null(),
      z.literal(30000),
      z.literal(60000),
      z.literal(120000),
      z.literal(300000),
      z.literal(600000),
    ]),
  })
  .strict();
export type AskSettings = z.infer<typeof askSettingsSchema>;
export const DEFAULT_ASK_SETTINGS: AskSettings = { askAnswerTimeoutMs: null };
export const answerQuestionInputSchema = z
  .object({
    questionId: z.string().min(1).max(192),
    answers: askAnswersSchema,
  })
  .strict();
export type AnswerQuestionInput = z.infer<typeof answerQuestionInputSchema>;
export function askQuestionViews(input: AskInput): AskQuestionView[] {
  return input.questions.map((question) => ({
    ...question,
    options: question.options.map((option) => ({
      ...option,
      ...normalizeAskOptionLabel(option.label),
    })),
  }));
}
/** Answers are matched to the saved publication, never to client-supplied questions. */
export function normalizeAskAnswers(
  questions: readonly AskQuestionView[],
  value: unknown,
): AskAnswer[] {
  const parsed = askAnswersSchema.safeParse(value);
  if (!parsed.success || parsed.data.length !== questions.length)
    throw new AskError('ask-answer-invalid');
  const answers = new Map(parsed.data.map((answer) => [answer.id, answer]));
  if (answers.size !== questions.length) throw new AskError('ask-answer-invalid');
  const result = questions.map((question) => {
    const answer = answers.get(question.id);
    if (!answer) throw new AskError('ask-answer-invalid');
    const selected = new Set(answer.selected);
    if (
      answer.selected.some((label) => !question.options.some((option) => option.label === label)) ||
      (question.type === 'text' && selected.size !== 0) ||
      (question.type === 'single' &&
        (selected.size > 1 || (selected.size > 0 && answer.custom !== undefined)))
    )
      throw new AskError('ask-answer-invalid');
    return {
      id: question.id,
      selected: question.options
        .filter((option) => selected.has(option.label))
        .map((option) => option.label),
      ...(answer.custom !== undefined ? { custom: answer.custom } : {}),
      ...(answer.note !== undefined ? { note: answer.note } : {}),
    };
  });
  parseAskResult({ type: 'ask-answer', source: 'user', answers: result });
  return result;
}
export function parseAskInput(value: unknown): AskInput {
  const parsed = askInputSchema.parse(value);
  if (new TextEncoder().encode(JSON.stringify(parsed)).byteLength > ASK_INPUT_MAX_BYTES)
    throw new AskError('ask-invalid-input');
  return parsed;
}
export function parseTeamWorkAskInput(value: unknown): TeamWorkAskInput {
  const parsed = teamWorkAskInputSchema.parse(value);
  if (new TextEncoder().encode(JSON.stringify(parsed)).byteLength > ASK_INPUT_MAX_BYTES)
    throw new AskError('ask-invalid-input');
  return parsed;
}

/** Early histories stored free-form answer text as `text`. Keep the saved rows intact. */
export function readSavedAskAnswers(value: string): AskAnswer[] {
  return (JSON.parse(value) as (AskAnswer & { text?: string })[]).map(({ text, ...answer }) => {
    if (!text?.trim()) return answer;
    if (answer.selected.length) return { ...answer, note: answer.note ?? text };
    return { ...answer, custom: answer.custom ?? text };
  });
}

export function savedAskResult(
  status: 'answered' | 'timeout',
  answers: AskAnswer[] | null,
  answerSources?: AskAnswerSources,
): AskResult {
  return parseAskResult({
    type: 'ask-answer',
    source: status === 'timeout' ? 'timeout' : answerSources ? 'team' : 'user',
    answers,
    ...(answerSources && { answerSources }),
  });
}

export function parseAskResult(value: unknown): AskResult {
  const parsed = askResultSchema.parse(value);
  if (new TextEncoder().encode(JSON.stringify(parsed)).byteLength > ASK_RESULT_MAX_BYTES)
    throw new AskError('ask-answer-invalid');
  return parsed;
}
