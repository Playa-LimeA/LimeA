import type { QuestionStore } from '../../harness/ports/question-store.ts';
import { browserAssistanceQuestion } from '../../shared/contracts/browser-assistance.ts';
import type { ToolScope } from '../../harness/ports/tool.ts';
import { ToolStorageError } from '../../harness/tools/dispatcher.ts';
import {
  ASK_ERROR_CODES,
  AskError,
  answerQuestionInputSchema,
  askSettingsSchema,
  parseAskInput,
  savedAskResult,
  type AskAnswer,
  type AskInput,
  type AskResult,
  type AskSettings,
  type TeamWorkAskInput,
  type ToolQuestion,
  type AnswerQuestionInput,
  type AskErrorCode,
} from '../../shared/contracts/tools/ask.ts';
import {
  parsePopQuizInput,
  parsePopQuizResult,
  continuePopQuizInputSchema,
  type ContinuePopQuizInput,
  type PopQuizInput,
} from '../../shared/contracts/tools/pop-quiz.ts';

export function createQuestionService(options: {
  store: QuestionStore;
  readAskSettings(signal: AbortSignal): Promise<AskSettings>;
  onTeamQuestionPending?(sessionId: string): void;
  /** 进入等待用户回应时调用，返回的函数在等待结束后调用。 */
  hold?(
    runId: string,
    question?: Pick<ToolQuestion, 'questionId' | 'questions'>,
  ): Promise<() => Promise<void>>;
}) {
  type Waiter = { wake(): void; refresh(): Promise<void>; failure?: unknown };
  const waiting = new Map<string, Waiter>();
  const reviewing = new Map<string, Waiter>();
  let closed = false;
  async function stored<T>(call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (error) {
      const detail =
        error && typeof error === 'object' && 'detail' in error ? error.detail : undefined;
      const code =
        detail && typeof detail === 'object' && 'code' in detail ? detail.code : undefined;
      if (typeof code === 'string' && (ASK_ERROR_CODES as readonly string[]).includes(code))
        throw new AskError(code as AskErrorCode);
      if (error instanceof AskError || error instanceof ToolStorageError) throw error;
      throw new ToolStorageError();
    }
  }
  async function changed(entry: Waiter): Promise<void> {
    try {
      await entry.refresh();
    } catch (error) {
      entry.failure = error;
      throw error;
    } finally {
      entry.wake();
    }
  }
  async function questionChanged(record: ToolQuestion): Promise<void> {
    const relatedId = record.relatedQuestionId;
    const entry = waiting.get(record.questionId);
    const related = relatedId ? waiting.get(relatedId) : undefined;
    await Promise.all([
      entry && changed(entry),
      related &&
        relatedId &&
        stored(() => options.store.getQuestion(relatedId)).then((saved) => {
          if (saved && saved.status !== 'pending') return changed(related);
        }),
    ]);
  }
  async function waitForAnswers(
    raw: AskInput,
    scope: ToolScope,
    toolName: 'Ask' | 'PopQuiz' | 'BrowserControl',
    roleAnswers?: AskAnswer[],
  ): Promise<AskResult> {
    if (closed || scope.signal.aborted) throw new AskError('ask-cancelled');
    if (!scope.executionId || !scope.runId) throw new AskError('ask-invalid-input');
    const input = parseAskInput(raw);
    let settings: AskSettings;
    try {
      settings =
        toolName === 'BrowserControl' || roleAnswers !== undefined
          ? { askAnswerTimeoutMs: null }
          : askSettingsSchema.parse(await options.readAskSettings(scope.signal));
    } catch (error) {
      if (scope.signal.aborted) throw new AskError('ask-cancelled');
      throw new AskError('ask-io-failed', error instanceof Error ? error.message : undefined);
    }
    if (scope.signal.aborted || closed) throw new AskError('ask-cancelled');
    // One publication per execution, including retries before the creation receipt is observed.
    const questionId = scope.executionId;
    if (waiting.has(questionId)) throw new AskError('ask-answer-conflict');
    const notification = Promise.withResolvers<void>();
    const entry: Waiter = {
      wake: notification.resolve,
      refresh: scope.onStateChanged ?? (async () => {}),
    };
    waiting.set(questionId, entry);
    const abort = () => notification.resolve();
    scope.signal.addEventListener('abort', abort, { once: true });
    let timer: ReturnType<typeof setTimeout> | undefined;
    let created = false;
    let completed = false;
    function schedule(record: ToolQuestion) {
      if (record.status !== 'pending' || record.deadlineAt === null) return;
      timer = setTimeout(
        () => {
          void expire();
        },
        Math.max(1, record.deadlineAt - Date.now()),
      );
    }
    async function expire() {
      try {
        const record = await stored(() =>
          options.store.settleQuestion({ questionId, reason: 'timeout' }),
        );
        if (record.status === 'pending') {
          schedule(record);
          return;
        }
        await questionChanged(record);
      } catch (error) {
        entry.failure = error;
        entry.wake();
      }
    }
    try {
      const record = await stored(() =>
        options.store.createQuestion({
          questionId,
          executionId: scope.executionId!,
          toolName,
          questions: input,
          ...(roleAnswers !== undefined && { roleAnswers }),
          timeoutMs: settings.askAnswerTimeoutMs,
        }),
      );
      created = true;
      if (record.status === 'pending' && record.delegatedTo)
        options.onTeamQuestionPending?.(record.delegatedTo.sessionId);
      await entry.refresh();
      if (record.status === 'pending' && !scope.signal.aborted) {
        schedule(record);
        const release = await options.hold?.(
          scope.runId,
          toolName === 'Ask' && !record.delegatedTo ? record : undefined,
        );
        try {
          await notification.promise;
        } finally {
          await release?.();
        }
      }
      if (scope.signal.aborted || closed) throw new AskError('ask-cancelled');
      if (entry.failure) throw entry.failure;
      const saved = await stored(() => options.store.getQuestion(questionId));
      if (!saved || (saved.status !== 'answered' && saved.status !== 'timeout'))
        throw new AskError('ask-expired');
      const result = savedAskResult(saved.status, saved.answers, saved.answerSources);
      completed = true;
      return result;
    } finally {
      if (timer) clearTimeout(timer);
      scope.signal.removeEventListener('abort', abort);
      waiting.delete(questionId);
      if (created && !completed) {
        const record = await stored(() =>
          options.store.settleQuestion({ questionId, reason: 'cancelled' }),
        );
        await questionChanged(record);
        await entry.refresh();
      }
    }
  }
  return {
    async browserAssist(raw: unknown, scope: ToolScope) {
      const result = await waitForAnswers(browserAssistanceQuestion(raw), scope, 'BrowserControl');
      if (result.source !== 'user' || !result.answers?.[0]?.selected.includes('Continue'))
        throw new Error('browser-assistance-cancelled');
    },
    ask(raw: AskInput, scope: ToolScope): Promise<AskResult> {
      return waitForAnswers(raw, scope, 'Ask');
    },
    askTeamWork(
      { questions, roleAnswers }: TeamWorkAskInput,
      scope: ToolScope,
    ): Promise<AskResult> {
      return waitForAnswers({ questions }, scope, 'Ask', roleAnswers ?? []);
    },
    async answerTeamWork(answers: AskAnswer[], scope: ToolScope) {
      if (closed || scope.signal.aborted) throw new AskError('ask-cancelled');
      const executionId = scope.executionId;
      if (!executionId) throw new AskError('ask-invalid-input');
      const record = await stored(() =>
        options.store.answerTeamWorkQuestion({ executionId, answers }),
      );
      await questionChanged(record);
      if (record.status === 'pending') throw new AskError('ask-expired');
      return { type: 'team-work-answer' as const, status: record.status };
    },
    async popQuiz(raw: PopQuizInput, scope: ToolScope) {
      const input = parsePopQuizInput(raw);
      if (scope.signal.aborted || closed) throw new AskError('ask-cancelled');
      if (input.action === 'grade') {
        if (!scope.runId || !scope.executionId) throw new AskError('ask-invalid-input');
        const questionId = input.quizId!;
        if (reviewing.has(questionId)) throw new AskError('ask-answer-conflict');
        const notification = Promise.withResolvers<void>();
        const entry: Waiter = {
          wake: notification.resolve,
          refresh: scope.onStateChanged ?? (async () => {}),
        };
        // 先注册等待，再发布结果，避免用户快速确认时丢失唤醒。
        reviewing.set(questionId, entry);
        const abort = () => entry.wake();
        scope.signal.addEventListener('abort', abort, { once: true });
        try {
          const record = await stored(() =>
            options.store.gradePopQuiz({
              questionId,
              executionId: scope.executionId!,
              runId: scope.runId!,
              grades: input.grades!,
            }),
          );
          await entry.refresh();
          if (record.review!.continuedAt === null && !scope.signal.aborted && !closed) {
            const release = await options.hold?.(scope.runId);
            try {
              await notification.promise;
            } finally {
              await release?.();
            }
          }
          if (scope.signal.aborted || closed) throw new AskError('ask-cancelled');
          if (entry.failure) throw entry.failure;
          const saved = await stored(() => options.store.getQuestion(questionId));
          if (saved?.review?.continuedAt == null) throw new AskError('ask-expired');
          return parsePopQuizResult({
            type: 'pop-quiz-graded',
            quizId: questionId,
            grades: saved.review.grades,
          });
        } finally {
          scope.signal.removeEventListener('abort', abort);
          reviewing.delete(questionId);
        }
      }
      const result = await waitForAnswers({ questions: input.questions! }, scope, 'PopQuiz');
      return parsePopQuizResult({
        type: 'pop-quiz-answer',
        quizId: scope.executionId,
        answers: result.answers,
        source: result.source,
      });
    },
    listQuestions(sessionId: string): Promise<ToolQuestion[]> {
      return stored(() => options.store.listQuestions(sessionId));
    },
    async continuePopQuiz(raw: ContinuePopQuizInput): Promise<ToolQuestion> {
      if (closed) throw new AskError('ask-expired');
      const input = continuePopQuizInputSchema.safeParse(raw);
      if (!input.success) throw new AskError('ask-answer-invalid');
      const record = await stored(() => options.store.continuePopQuiz(input.data));
      const entry = reviewing.get(record.questionId);
      if (entry) await changed(entry);
      return record;
    },
    async answerQuestion(raw: AnswerQuestionInput): Promise<ToolQuestion> {
      if (closed) throw new AskError('ask-expired');
      const input = answerQuestionInputSchema.safeParse(raw);
      if (!input.success) throw new AskError('ask-answer-invalid');
      const record = await stored(() => options.store.answerQuestion(input.data));
      await questionChanged(record);
      if (record.status !== 'answered') throw new AskError('ask-expired');
      return record;
    },
    async dispose() {
      closed = true;
      for (const entry of reviewing.values()) {
        entry.failure = new AskError('ask-cancelled');
        entry.wake();
      }
      await Promise.all(
        [...waiting.entries()].map(async ([questionId, entry]) => {
          entry.failure = new AskError('ask-cancelled');
          try {
            await stored(() => options.store.settleQuestion({ questionId, reason: 'cancelled' }));
          } finally {
            await changed(entry);
          }
        }),
      );
    },
  };
}
