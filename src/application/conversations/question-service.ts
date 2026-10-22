import type { QuestionStore } from '../../harness/ports/question-store.ts';
import type { ToolScope } from '../../harness/ports/tool.ts';
import { ToolStorageError } from '../../harness/tools/dispatcher.ts';
import {
  ASK_ERROR_CODES,
  AskError,
  answerQuestionInputSchema,
  askSettingsSchema,
  parseAskInput,
  parseAskResult,
  type AskInput,
  type AskResult,
  type AskSettings,
  type ToolQuestion,
  type AnswerQuestionInput,
  type AskErrorCode,
} from '../../shared/contracts/tools/ask.ts';

export function createQuestionService(options: {
  store: QuestionStore;
  readAskSettings(signal: AbortSignal): Promise<AskSettings>;
}) {
  type Waiter = { wake(): void; refresh(): Promise<void>; failure?: unknown };
  const waiting = new Map<string, Waiter>();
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
  return {
    async ask(raw: AskInput, scope: ToolScope): Promise<AskResult> {
      if (closed || scope.signal.aborted) throw new AskError('ask-cancelled');
      if (!scope.executionId || !scope.runId) throw new AskError('ask-invalid-input');
      const input = parseAskInput(raw);
      let settings: AskSettings;
      try {
        settings = askSettingsSchema.parse(await options.readAskSettings(scope.signal));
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
          await changed(entry);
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
            questions: input,
            timeoutMs: settings.askAnswerTimeoutMs,
          }),
        );
        created = true;
        await entry.refresh();
        if (record.status === 'pending' && !scope.signal.aborted) {
          schedule(record);
          await notification.promise;
        }
        if (scope.signal.aborted || closed) throw new AskError('ask-cancelled');
        if (entry.failure) throw entry.failure;
        const saved = await stored(() => options.store.getQuestion(questionId));
        if (!saved || (saved.status !== 'answered' && saved.status !== 'timeout'))
          throw new AskError('ask-expired');
        const result = parseAskResult({
          type: 'ask-answer',
          source: saved.status === 'answered' ? 'user' : 'timeout',
          answers: saved.answers,
        });
        completed = true;
        return result;
      } finally {
        if (timer) clearTimeout(timer);
        scope.signal.removeEventListener('abort', abort);
        waiting.delete(questionId);
        if (created && !completed) {
          await stored(() => options.store.settleQuestion({ questionId, reason: 'cancelled' }));
          await entry.refresh();
        }
      }
    },
    listQuestions(sessionId: string): Promise<ToolQuestion[]> {
      return stored(() => options.store.listQuestions(sessionId));
    },
    async answerQuestion(raw: AnswerQuestionInput): Promise<ToolQuestion> {
      if (closed) throw new AskError('ask-expired');
      const input = answerQuestionInputSchema.safeParse(raw);
      if (!input.success) throw new AskError('ask-answer-invalid');
      const record = await stored(() => options.store.answerQuestion(input.data));
      const entry = waiting.get(record.questionId);
      if (entry) await changed(entry);
      if (record.status !== 'answered') throw new AskError('ask-expired');
      return record;
    },
    async dispose() {
      closed = true;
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
