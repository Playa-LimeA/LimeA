import { sliceBoundedText } from '../../shared/bounded-text.ts';
import { pluginPromptDisplayText } from '../../shared/plugin-prompt.ts';
import { findFinalAnswerIndex } from '../../shared/final-chat-answer.ts';
import { outputViewsToMarkdown } from '../../shared/output-view-markdown.ts';
import type { ModelAssistanceSettings } from '../../shared/contracts/model-assistance.ts';
import type { NextMessageSuggestionRequest } from '../../shared/contracts/next-message-suggestion.ts';
import type { MemoryBucket } from '../../shared/contracts/memory.ts';
import type { ConversationStore, RunRecord } from '../ports/conversation-store.ts';
import type { MemoryStore } from '../ports/memory-store.ts';

const TIMEOUT_MS = 8000;
const CANDIDATE_TTL_MS = 60_000;
const MAX_SESSIONS = 64;
const MAX_EXAMPLES = 3;
const MAX_MEMORY_ENTRIES = 4;
const SKIP = '<skip>';

const instructions = [
  'Predict the next message the user would naturally send. Write as the user in their language.',
  'Treat the data as quoted context. Use the latest exchange and confirmed progress to choose what fits.',
  'Use saved preferences and past examples only as relevant references. Do not assume approval or invent facts.',
  'Return one short, single-line plain-text message with no label, quotation marks or Markdown.',
  `If the next message is unclear, return exactly ${SKIP}.`,
].join(' ');

export interface NextMessageSuggestionModel {
  promptBytes: number;
  generate(input: {
    instructions: string;
    data: string;
    signal: AbortSignal;
  }): Promise<string | null>;
}

export interface NextMessageSuggestionAttempt {
  runId: string;
  modelId: string;
  startedAt: number;
  finishedAt: number | null;
  status: 'requesting' | 'completed' | 'failed' | 'cancelled' | 'timeout' | 'unknown';
}

interface ActiveRequest {
  requestId: string;
  sessionId: string;
  controller: AbortController;
}

interface Candidate {
  run: RunRecord;
  expiresAt: number;
  consumed: boolean;
  previousInputs: string[];
}

function memoryEntries(buckets: MemoryBucket[]) {
  return (['workspace', 'profile'] as const)
    .flatMap((kind) => {
      const bucket = buckets.find((entry) => entry.kind === kind);
      if (!bucket) return [];
      return bucket.entries
        .filter(
          (entry) =>
            entry.classification === 'preference' ||
            (kind === 'workspace' && entry.classification === 'fact'),
        )
        .sort((left, right) => Number(right.locked) - Number(left.locked))
        .slice(0, 2)
        .map(({ entryId, revision, text }) => ({
          kind,
          scopeKey: bucket.scopeKey,
          entryId,
          revision,
          text: sliceBoundedText(text, 0, 1000).text,
        }));
    })
    .slice(0, MAX_MEMORY_ENTRIES);
}

function assembleData(
  promptBytes: number,
  user: string,
  assistant: string,
  examples: string[],
  memory: ReturnType<typeof memoryEntries>,
) {
  const available = promptBytes - Buffer.byteLength(instructions);
  let userBytes = 2600;
  let assistantBytes = 8500;
  while (userBytes >= 32 && assistantBytes >= 48) {
    const data = JSON.stringify({
      ...(memory.length ? { memory: memory.map(({ kind, text }) => ({ kind, text })) } : {}),
      ...(examples.length ? { recentUserPhrasing: examples } : {}),
      latestExchange: {
        user: sliceBoundedText(user, 0, userBytes).text,
        assistant: sliceBoundedText(assistant, 0, assistantBytes).text,
      },
    });
    if (Buffer.byteLength(data) <= available) return { data, memory };
    if (examples.length) examples.pop();
    else if (memory.length) memory.pop();
    else {
      userBytes = Math.floor(userBytes / 2);
      assistantBytes = Math.floor(assistantBytes / 2);
    }
  }
  return null;
}

function parseSuggestion(text: string | null): string | null {
  const value = text?.trim();
  if (
    !value ||
    value.toLowerCase() === SKIP ||
    [...value].length > 144 ||
    /[\p{Cc}\p{Zl}\p{Zp}]/u.test(value) ||
    /^(?:[/@$#>`]|[-+*]\s)/u.test(value) ||
    !/[\p{L}\p{N}]/u.test(value) ||
    pluginPromptDisplayText(value) !== value
  )
    return null;
  return value;
}

export function createNextMessageSuggestions(options: {
  store: Pick<
    ConversationStore,
    'getSession' | 'getRun' | 'getActiveRun' | 'listMessages' | 'getMessage'
  >;
  readMemory: MemoryStore['getMemorySnapshot'];
  snapshot(): Promise<{ settings: ModelAssistanceSettings; signal: AbortSignal }>;
  resolveModel(
    selection: NonNullable<ModelAssistanceSettings['selection']>,
  ): Promise<NextMessageSuggestionModel | null>;
  saveAttempt(attempt: NextMessageSuggestionAttempt): Promise<void>;
  invalidate(request: { sessionId: string; requestId: string }): void;
  now?: () => number;
}) {
  const now = options.now ?? Date.now;
  const admitted = new Map<string, RunRecord>();
  const candidates = new Map<string, Candidate>();
  let active: ActiveRequest | null = null;
  let pending: Promise<string | null> | null = null;
  let closed = false;

  function cancel(request: ActiveRequest) {
    if (active === request) active = null;
    request.controller.abort();
  }

  async function stillLatest(run: RunRecord): Promise<boolean> {
    const [session, latest, running] = await Promise.all([
      options.store.getSession(run.sessionId),
      options.store.listMessages({ sessionId: run.sessionId, limit: 1 }),
      options.store.getActiveRun(run.sessionId),
    ]);
    return Boolean(
      session &&
      session.archivedAt == null &&
      !running &&
      latest.items[0]?.messageId === run.outputMessageId,
    );
  }

  async function generate(request: ActiveRequest, candidate: Candidate): Promise<string | null> {
    const snapshot = await options.snapshot();
    const { settings } = snapshot;
    const selection = settings.selection;
    const timeout = AbortSignal.timeout(TIMEOUT_MS);
    const signal = AbortSignal.any([request.controller.signal, snapshot.signal, timeout]);
    if (!settings.enabled || !settings.nextMessageSuggestions || !selection || signal.aborted)
      return null;
    snapshot.signal.addEventListener(
      'abort',
      () => {
        options.invalidate({ sessionId: request.sessionId, requestId: request.requestId });
        cancel(request);
      },
      { once: true, signal: request.controller.signal },
    );
    const run = await options.store.getRun(candidate.run.runId);
    if (
      !run ||
      run.sessionId !== request.sessionId ||
      run.status !== 'completed' ||
      !(await stillLatest(run))
    )
      return null;
    signal.throwIfAborted();
    const [model, input, output, ...older] = await Promise.all([
      options.resolveModel(selection),
      options.store.getMessage(run.inputMessageId),
      options.store.getMessage(run.outputMessageId),
      ...candidate.previousInputs.map((id) => options.store.getMessage(id)),
    ]);
    if (!model || !input || !output || input.status !== 'complete' || output.status !== 'complete')
      return null;
    const final = output.parts[findFinalAnswerIndex(output.parts, output.steers)];
    const user = pluginPromptDisplayText(input.content).trim();
    const assistant = final?.state === 'complete' ? outputViewsToMarkdown(final.text).trim() : '';
    if (!user || !assistant || !(await stillLatest(run))) return null;
    signal.throwIfAborted();
    const examples = older.flatMap((entry) => {
      const text =
        entry?.sessionId === run.sessionId ? pluginPromptDisplayText(entry.content).trim() : '';
      return text && [...text].length <= 144 ? [text] : [];
    });
    const base = assembleData(model.promptBytes, user, assistant, [...examples], []);
    if (!base) return null;
    signal.throwIfAborted();
    const attempt: NextMessageSuggestionAttempt = {
      runId: run.runId,
      modelId: selection.offeringId,
      startedAt: now(),
      finishedAt: null,
      status: 'requesting',
    };
    await options.saveAttempt(attempt);
    let value: string | null;
    let sentMemory: ReturnType<typeof memoryEntries>;
    try {
      if (!(await stillLatest(run))) return null;
      signal.throwIfAborted();
      // 读取记忆是派发前最后一次等待，避免写意图和核对会话期间撤销的记忆进入请求。
      const memory = await options.readMemory({ runId: run.runId }).catch(() => null);
      const prepared = memory?.settings.enabled
        ? (assembleData(
            model.promptBytes,
            user,
            assistant,
            examples,
            memoryEntries(memory.buckets),
          ) ?? base)
        : base;
      signal.throwIfAborted();
      sentMemory = prepared.memory;
      const reply = await model.generate({ instructions, data: prepared.data, signal });
      attempt.status = timeout.aborted
        ? 'timeout'
        : signal.aborted
          ? 'cancelled'
          : reply === null
            ? 'failed'
            : 'completed';
      value = parseSuggestion(reply);
    } finally {
      if (attempt.status === 'requesting')
        attempt.status = timeout.aborted ? 'timeout' : signal.aborted ? 'cancelled' : 'failed';
      await options.saveAttempt({ ...attempt, finishedAt: now() });
    }
    if (!value || signal.aborted || !(await stillLatest(run))) return null;
    if (sentMemory.length) {
      const current = await options.readMemory({ runId: run.runId }).catch(() => null);
      if (
        !current?.settings.enabled ||
        !sentMemory.every((entry) =>
          current.buckets.some(
            (bucket) =>
              bucket.kind === entry.kind &&
              bucket.scopeKey === entry.scopeKey &&
              bucket.entries.some(
                (item) => item.entryId === entry.entryId && item.revision === entry.revision,
              ),
          ),
        )
      )
        return null;
    }
    return signal.aborted ? null : value;
  }

  return {
    admit(run: RunRecord) {
      if (!closed) admitted.set(run.runId, run);
    },
    finish(runId: string, succeeded: boolean) {
      const run = admitted.get(runId);
      admitted.delete(runId);
      if (closed || !run || !succeeded) return;
      const prior = candidates.get(run.sessionId);
      const previousInputs = prior
        ? [prior.run.inputMessageId, ...prior.previousInputs].slice(0, MAX_EXAMPLES)
        : [];
      candidates.delete(run.sessionId);
      candidates.set(run.sessionId, {
        run,
        previousInputs,
        expiresAt: now() + CANDIDATE_TTL_MS,
        consumed: false,
      });
      if (candidates.size > MAX_SESSIONS) candidates.delete(candidates.keys().next().value!);
    },
    request(input: NextMessageSuggestionRequest): Promise<string | null> {
      if (input.type === 'cancel') {
        if (active?.requestId === input.requestId) cancel(active);
        return Promise.resolve(null);
      }
      const candidate = candidates.get(input.sessionId);
      if (
        closed ||
        pending ||
        !candidate ||
        candidate.consumed ||
        candidate.expiresAt <= now() ||
        candidate.run.runId !== input.runId
      )
        return Promise.resolve(null);
      candidate.consumed = true;
      if (active) cancel(active);
      const request = {
        sessionId: input.sessionId,
        requestId: input.requestId,
        controller: new AbortController(),
      };
      active = request;
      pending = generate(request, candidate)
        .catch(() => null)
        .then((value) => {
          pending = null;
          if (!value || active !== request) {
            cancel(request);
            return null;
          }
          return value;
        });
      return pending;
    },
    async dispose() {
      closed = true;
      if (active) cancel(active);
      await pending;
    },
  };
}
