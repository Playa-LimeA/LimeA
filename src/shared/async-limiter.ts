// Adapted from DeepSeek Harness d7432673, packages/attachment/attachment-local/src/compression-limiter.ts
// Copyright (c) 2026 DeepSeek. MIT License. See LICENSES/DeepSeek-Harness-LICENSE.txt.

/** FIFO concurrency bound. Cancellation removes waiting work without releasing active slots. */
export class AsyncLimiter {
  private active = 0;
  private readonly waiting: Array<() => void> = [];
  readonly concurrency: number;
  private readonly failure: (reason: unknown) => Error;

  constructor(
    concurrency: number,
    failure: (reason: unknown) => Error = (reason) =>
      reason instanceof Error
        ? reason
        : new Error('Task rejected with a non-Error value.', { cause: reason }),
  ) {
    if (!Number.isSafeInteger(concurrency) || concurrency < 1)
      throw new Error('Invalid concurrency');
    this.concurrency = concurrency;
    this.failure = failure;
  }

  run<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (signal?.aborted) return Promise.reject(signal.reason);
    return new Promise<T>((resolve, reject) => {
      const onAbort = () => {
        const index = this.waiting.indexOf(start);
        if (index === -1) return;
        this.waiting.splice(index, 1);
        signal!.removeEventListener('abort', onAbort);
        reject(signal!.reason);
      };
      const start = () => {
        signal?.removeEventListener('abort', onAbort);
        if (signal?.aborted) {
          reject(signal.reason);
          this.waiting.shift()?.();
          return;
        }
        this.active++;
        const release = () => {
          this.active--;
          this.waiting.shift()?.();
        };
        void Promise.resolve()
          .then(task)
          .then(
            (value) => {
              release();
              resolve(value);
            },
            (error: unknown) => {
              release();
              reject(this.failure(error));
            },
          );
      };
      if (this.active < this.concurrency) start();
      else {
        this.waiting.push(start);
        signal?.addEventListener('abort', onAbort, { once: true });
        if (signal?.aborted) onAbort();
      }
    });
  }
}
