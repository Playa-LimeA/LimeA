// Adapted from DeepSeek Harness d7432673, packages/attachment/attachment-local/src/index.ts
// Copyright (c) 2026 DeepSeek. MIT License. See LICENSES/DeepSeek-Harness-LICENSE.txt.
function abortReason(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  return reason instanceof Error
    ? reason
    : new Error('Attachment request cancelled with a non-Error reason.', { cause: reason });
}

export class SharedRequest<T> {
  readonly controller = new AbortController();
  readonly promise: Promise<T>;
  private settled = false;
  private waiters = 0;

  constructor(start: (signal: AbortSignal) => Promise<T>) {
    this.promise = start(this.controller.signal).finally(() => {
      this.settled = true;
    });
  }

  wait(signal?: AbortSignal): Promise<T> {
    signal?.throwIfAborted();
    this.waiters += 1;
    if (signal === undefined) {
      return this.promise.finally(() => {
        this.release(false);
      });
    }
    let released = false;
    const release = (cancelled: boolean): void => {
      if (released) return;
      released = true;
      this.release(cancelled, signal);
    };
    return new Promise<T>((resolve, reject) => {
      const abort = (): void => {
        release(true);
        reject(abortReason(signal));
      };
      signal.addEventListener('abort', abort, { once: true });
      void this.promise.then(
        (value) => {
          signal.removeEventListener('abort', abort);
          release(false);
          resolve(value);
        },
        (error: unknown) => {
          signal.removeEventListener('abort', abort);
          release(false);
          reject(
            error instanceof Error
              ? error
              : new Error('Shared image request failed', { cause: error }),
          );
        },
      );
    });
  }

  private release(cancelled: boolean, signal?: AbortSignal): void {
    this.waiters -= 1;
    if (cancelled && this.waiters === 0 && !this.settled && signal !== undefined) {
      this.controller.abort(abortReason(signal));
    }
  }
}
