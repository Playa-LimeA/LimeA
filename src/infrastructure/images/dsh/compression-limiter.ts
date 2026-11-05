// Adapted from DeepSeek Harness d7432673, packages/attachment/attachment-local/src/compression-limiter.ts
// Copyright (c) 2026 DeepSeek. MIT License. See LICENSES/DeepSeek-Harness-LICENSE.txt.
/** Instance-owned concurrency bound for native image transformations. */
import { AsyncLimiter } from '../../concurrency/async-limiter.ts';

/**
 * Preserve Error rejections and normalize non-Error native binding values.
 * @param reason - rejection reason returned by a compression task.
 * @returns an Error suitable for promise rejection.
 */
export function compressionFailure(reason: unknown): Error {
  return reason instanceof Error
    ? reason
    : new Error('Image compression task rejected with a non-Error value.', { cause: reason });
}

/** FIFO limiter for asynchronous compression work. */
export class CompressionLimiter extends AsyncLimiter {
  constructor(concurrency: number) {
    super(concurrency, compressionFailure);
  }
}
