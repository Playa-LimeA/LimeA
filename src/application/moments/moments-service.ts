import type { ModelDriver } from '../../harness/ports/model-driver.ts';
import type { MomentsRequest } from '../../shared/contracts/moments.ts';
import type { UserProfile } from '../../shared/contracts/user-profile.ts';
import type { MomentJob, MomentsStore } from '../ports/moments-store.ts';
import { generateMoment, InvalidMomentResult } from './moment-generation.ts';

const CHECK_INTERVAL_MS = 15_000;
type Settlement = Omit<Parameters<MomentsStore['settleMomentAction']>[0], 'id'>;

export function createMomentsService(options: {
  store: MomentsStore;
  currentModel: () => Promise<{
    model: ModelDriver;
    replyLanguage: UserProfile['replyLanguage'];
    nickname: string;
  } | null>;
  onError?: () => void;
}) {
  const { store } = options;
  let closed = false;
  let timer: ReturnType<typeof setInterval> | undefined;
  let starting: Promise<void> | undefined;
  let busy: Promise<void> | undefined;
  let nudged = false;
  let active: { id: string; controller: AbortController } | undefined;

  async function decide(job: MomentJob, signal: AbortSignal): Promise<Settlement> {
    if (closed) return { outcome: 'interrupted' };
    const current = await options.currentModel().catch(() => null);
    if (signal.aborted) return { outcome: 'interrupted' };
    if (!current) return { outcome: 'no-model' };
    let started = false;
    let admitted = false;
    let stale = false;
    let capped = false;
    try {
      return await generateMoment({
        source: job,
        model: current.model,
        language: current.replyLanguage,
        userNickname: current.nickname,
        signal,
        beforeSend: async () => {
          signal.throwIfAborted();
          const admission = await store.beginMomentInvocation({ id: job.id, now: Date.now() });
          if (admission !== 'ready') {
            stale = admission === 'stale';
            capped = admission === 'daily-cap';
            throw new Error('moment-action-rejected');
          }
          admitted = true;
          signal.throwIfAborted();
          started = true;
        },
      });
    } catch (error) {
      // Once dispatched an incomplete response may already have incurred usage. Never replay it.
      if (started && !(error instanceof InvalidMomentResult)) return { outcome: 'unknown' };
      if (admitted && !started) return { outcome: 'not-sent' };
      if (capped) return { outcome: 'failed', errorCode: 'daily-cap' };
      // Nothing was sent: the store gives the opportunity back unless it was revoked.
      return { outcome: stale || signal.aborted ? 'interrupted' : 'failed' };
    }
  }
  async function processOne() {
    // Claim consumes one opportunity durably even if the application exits before generation.
    const job = await store.claimMomentAction({ now: Date.now() });
    if (!job) return;
    const controller = new AbortController();
    active = { id: job.id, controller };
    try {
      const result = await decide(job, controller.signal);
      await store.settleMomentAction({
        id: job.id,
        ...(controller.signal.aborted && result.outcome === 'publish'
          ? // The model already answered. Shutdown leaves the result unconfirmed; a revocation discards it.
            { outcome: closed ? 'unknown' : 'skip' }
          : result),
      });
    } finally {
      active = undefined;
    }
  }
  function run(): Promise<void> {
    if (closed || !timer) return Promise.resolve();
    busy ??= processOne()
      .catch(() => options.onError?.())
      .finally(() => {
        busy = undefined;
        if (nudged) {
          nudged = false;
          void run();
        }
      });
    return busy;
  }
  async function start() {
    await store.recoverMomentActions({ now: Date.now() });
    if (closed) return;
    timer = setInterval(() => void run(), CHECK_INTERVAL_MS);
    timer.unref?.();
    void run();
  }
  return {
    start: () => (closed ? Promise.resolve() : (starting ??= start())),
    run,
    api: {
      async request(input: MomentsRequest) {
        const state = await store.momentsRequest(input);
        if (
          input.op === 'enable' ||
          input.op === 'member' ||
          input.op === 'pace' ||
          input.op === 'character-interaction'
        ) {
          const pending = active;
          if (
            pending &&
            !(await store.validateMomentAction({ id: pending.id }).catch(() => {
              options.onError?.();
              return false;
            }))
          )
            pending.controller.abort();
        }
        if (input.op === 'post' || input.op === 'comment' || input.op === 'retry-reply') {
          if (busy) nudged = true;
          else void run();
        }
        return state;
      },
    },
    async dispose() {
      closed = true;
      clearInterval(timer);
      active?.controller.abort();
      await starting;
      await busy;
    },
  };
}
