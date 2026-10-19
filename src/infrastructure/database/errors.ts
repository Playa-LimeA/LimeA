import type { StorageFailure } from '../../shared/contracts/database.ts';

export class StorageError extends Error {
  readonly detail: StorageFailure;
  constructor(detail: StorageFailure, cause?: unknown) {
    super(detail.message, { cause });
    this.detail = detail;
    this.name = 'StorageError';
  }
}

export function fail(code: string, message: string): never {
  throw new StorageError({ code, message });
}

export function serializeFailure(error: unknown): StorageFailure {
  if (error instanceof AggregateError && error.cause) {
    const primary = serializeFailure(error.cause);
    return {
      ...primary,
      secondaryErrors: [
        ...(primary.secondaryErrors ?? []),
        ...error.errors.filter((item) => item !== error.cause).map(String),
      ],
    };
  }
  return error instanceof StorageError
    ? error.detail
    : {
        code: 'storage-failed',
        message: error instanceof Error ? error.message : String(error),
      };
}
