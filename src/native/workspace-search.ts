import { loadNative } from './load.ts';

interface Batch {
  visited: number;
  status: 'more' | 'done' | 'entry-limit' | 'time-limit';
  entries: {
    path: string;
    kind: 'file' | 'directory' | 'symlink' | 'unknown';
    mtimeMs: number;
  }[];
}

export interface NameIndex {
  append(paths: string, folded: string): void;
  query(): {
    search(needle: string, prefix: string): Promise<string[]>;
    cancel(): void;
  };
}

interface Engine {
  NameIndex: new () => NameIndex;
  DirectoryWalk: new (
    root: string,
    excluded: readonly string[],
    maximum?: number,
  ) => {
    read(remainingMs?: number): Promise<Batch>;
    cancel(): void;
  };
}

let engine: Engine | undefined;

function load() {
  engine ??= loadNative('workspace-search') as Engine;
  return engine;
}

export function createNameIndex() {
  return new (load().NameIndex)();
}

export async function matchNames(
  index: NameIndex,
  query: string,
  scope: string | undefined,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const task = index.query();
  const cancel = () => task.cancel();
  signal.addEventListener('abort', cancel, { once: true });
  try {
    return await task.search(query.toLowerCase(), scope && scope !== '.' ? scope + '/' : '');
  } finally {
    signal.removeEventListener('abort', cancel);
    signal.throwIfAborted();
  }
}

/** Only accepts the canonical path already approved by the caller. No options lists one level. */
export async function* directoryBatches(
  root: string,
  signal: AbortSignal,
  recursive?: { maximum: number; deadline: number; excluded: readonly string[] },
) {
  signal.throwIfAborted();
  const walk = new (load().DirectoryWalk)(root, recursive?.excluded ?? [], recursive?.maximum);
  const cancel = () => walk.cancel();
  signal.addEventListener('abort', cancel, { once: true });
  try {
    for (;;) {
      signal.throwIfAborted();
      const remaining = recursive && Math.max(0, Math.ceil(recursive.deadline - performance.now()));
      const batch = await walk.read(remaining);
      signal.throwIfAborted();
      yield batch;
      if (batch.status !== 'more') return;
    }
  } catch (error) {
    signal.throwIfAborted();
    const code = error instanceof Error ? error.message : 'EIO';
    throw Object.assign(new Error('Directory scan failed', { cause: error }), { code });
  } finally {
    signal.removeEventListener('abort', cancel);
    walk.cancel();
  }
}
