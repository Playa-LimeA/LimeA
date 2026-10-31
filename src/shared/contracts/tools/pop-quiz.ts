import { z } from 'zod';
import { askAnswerSchema, askQuestionSchema } from './ask.ts';

export const POP_QUIZ_INPUT_MAX_BYTES = 192 * 1024;
export const POP_QUIZ_RESULT_MAX_BYTES = 64 * 1024;

export const popQuizGradeSchema = z
  .object({
    id: z.string().min(1).max(64),
    verdict: z.enum(['correct', 'incorrect', 'uncertain']),
    explanation: z.string().trim().min(1).max(2000),
    referenceAnswer: z.string().trim().min(1).max(2000).optional(),
  })
  .strict();
export const popQuizGradesSchema = z
  .array(popQuizGradeSchema)
  .min(1)
  .max(3)
  .refine((grades) => new Set(grades.map((grade) => grade.id)).size === grades.length);
export type PopQuizGrade = z.infer<typeof popQuizGradeSchema>;
export interface PopQuizReview {
  reviewerName: string;
  status: 'checking' | 'graded' | 'interrupted';
  grades: PopQuizGrade[] | null;
  continuedAt: number | null;
  awaitingContinue: boolean;
}

export const continuePopQuizInputSchema = z
  .object({ questionId: z.string().min(1).max(192) })
  .strict();
export type ContinuePopQuizInput = z.infer<typeof continuePopQuizInputSchema>;

/** 与 Automation 一样使用单个对象描述动作，兼容要求工具参数根节点为对象的模型。 */
export const popQuizInputSchema = z
  .object({
    action: z
      .enum(['ask', 'grade'])
      .optional()
      .describe('ask: publish a quiz; grade: save feedback after receiving pop-quiz-answer'),
    topic: z.string().min(1).max(200).optional(),
    questions: z.array(askQuestionSchema).min(1).max(3).optional(),
    quizId: z.string().min(1).max(192).optional(),
    grades: popQuizGradesSchema.optional(),
  })
  .strict()
  .superRefine((input, ctx) => {
    if (input.action === 'grade') {
      if (!input.quizId || !input.grades || input.questions || input.topic)
        ctx.addIssue({ code: 'custom', message: '批改需要 quizId 和 grades，不得重新出题' });
    } else {
      if (!input.questions || input.quizId || input.grades)
        ctx.addIssue({ code: 'custom', message: '出题需要 questions，不得包含批改结果' });
      const ids = new Set<string>();
      input.questions?.forEach((question, index) => {
        if (ids.has(question.id))
          ctx.addIssue({
            code: 'custom',
            path: ['questions', index, 'id'],
            message: '问题标识在本次抽查内必须唯一',
          });
        ids.add(question.id);
      });
    }
  });

const answerResultSchema = z
  .object({
    type: z.literal('pop-quiz-answer'),
    // 旧版本的历史结果没有 quizId，仍允许读取。
    quizId: z.string().min(1).max(192).optional(),
    answers: z
      .array(askAnswerSchema)
      .max(3)
      .refine((answers) => new Set(answers.map((answer) => answer.id)).size === answers.length),
    source: z.enum(['user', 'timeout']),
  })
  .strict()
  .superRefine((result, ctx) => {
    if (result.source === 'timeout' && result.answers.length !== 0)
      ctx.addIssue({ code: 'custom', path: ['answers'], message: '超时不得携带未提交草稿' });
    if (result.source === 'user' && result.answers.length === 0)
      ctx.addIssue({ code: 'custom', path: ['answers'], message: '提交必须包含本批所有题目' });
  });
export const popQuizResultSchema = z.union([
  answerResultSchema,
  z
    .object({
      type: z.literal('pop-quiz-graded'),
      quizId: z.string().min(1).max(192),
      grades: popQuizGradesSchema,
    })
    .strict(),
]);
export type PopQuizInput = z.infer<typeof popQuizInputSchema>;
export type PopQuizResult = z.infer<typeof popQuizResultSchema>;

export function parsePopQuizInput(value: unknown): PopQuizInput {
  const parsed = popQuizInputSchema.parse(value);
  if (new TextEncoder().encode(JSON.stringify(parsed)).byteLength > POP_QUIZ_INPUT_MAX_BYTES)
    throw new Error('pop-quiz-invalid-input');
  return parsed;
}
export function parsePopQuizResult(value: unknown): PopQuizResult {
  const parsed = popQuizResultSchema.parse(value);
  if (new TextEncoder().encode(JSON.stringify(parsed)).byteLength > POP_QUIZ_RESULT_MAX_BYTES)
    throw new Error('pop-quiz-answer-invalid');
  return parsed;
}
