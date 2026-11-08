import { FileReadError } from '../ports/file-reader.ts';

export type ExecutionOutcome =
  | { status: 'completed' | 'cancelled'; errorCode?: never }
  | { status: 'failed'; errorCode?: string };

export const failedOutcome = (errorCode?: string): ExecutionOutcome => ({
  status: 'failed',
  ...(errorCode === undefined ? {} : { errorCode }),
});

export class RunBoundaryError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.code = code;
  }
}

export function runErrorCode(error: unknown, boundaryError?: string): string {
  if (boundaryError) return boundaryError;
  if (error instanceof RunBoundaryError || error instanceof FileReadError) return error.code;
  return contextErrorCode(error) ?? 'request-failed';
}

export function contextErrorCode(error: unknown): string | undefined {
  switch (error instanceof Error ? error.name : '') {
    case 'ContextHistoryTooLargeError':
      return 'context-history-too-large';
    case 'ContextNoBoundaryError':
      return 'context-no-compressible-history';
    case 'ContextOutputLimitError':
      return 'context-output-limit-too-large';
    case 'ContextCompactionLimitError':
      return 'context-compaction-limit';
    case 'ContextCompactionError':
      return 'context-compaction-failed';
    default:
      return undefined;
  }
}

export function resolveRunOutcome(input: {
  candidate: ExecutionOutcome;
  storageFailed: boolean;
  aborted: boolean;
  boundaryError?: string | undefined;
}): ExecutionOutcome {
  if (input.storageFailed) return failedOutcome('conversation-storage-failed');
  const candidate = input.boundaryError ? failedOutcome(input.boundaryError) : input.candidate;
  if (
    input.aborted &&
    !['model-output-too-large', 'tool-input-too-large', 'tool-result-unknown'].includes(
      candidate.errorCode ?? '',
    )
  )
    return { status: 'cancelled' };
  return candidate;
}
