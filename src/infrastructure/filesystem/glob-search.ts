import { join, relative } from 'node:path';
import type { directoryBatches } from '../../native/workspace-search.ts';
import type { FileSearchScope } from '../../harness/ports/file-search.ts';
import { FileSearchError } from '../../harness/ports/file-search.ts';
import {
  GLOB_MAX_RESULTS,
  GLOB_MAX_VISITED_ENTRIES,
  SEARCH_MAX_RESULT_BYTES,
  SEARCH_TIMEOUT_MS,
  SEARCH_VCS_DIRECTORIES,
  globResultSchema,
  type GlobInput,
  type GlobResult,
} from '../../shared/contracts/tools/search.ts';
import { searchFailure } from './search-path.ts';
import { searchMatcher } from './search-pattern.ts';

export interface GlobDirectoryEntry {
  name: string;
  isSymbolicLink(): boolean;
  isDirectory(): boolean;
  isFile(): boolean;
}

interface GlobFileInfo {
  isDirectory(): boolean;
  isFile(): boolean;
  mtimeMs: number;
  identity?: string;
}

type GlobSource = {
  root(): Promise<string>;
  inspect(root: string, path: string): Promise<GlobFileInfo>;
  display(path: string): string;
} & (
  | { batches: typeof directoryBatches }
  | { entries(root: string, directory: string): AsyncIterable<GlobDirectoryEntry> }
);

class ScanLimit extends Error {
  readonly reason: 'time-limit' | 'entry-limit';
  constructor(reason: ScanLimit['reason']) {
    super(reason);
    this.reason = reason;
  }
}

export async function searchGlob(
  input: GlobInput,
  scope: Pick<FileSearchScope, 'signal'>,
  source: GlobSource,
  limits: { timeoutMs?: number; maxVisitedEntries?: number; verifyWithinDeadline?: boolean } = {},
): Promise<GlobResult> {
  const deadline = performance.now() + (limits.timeoutMs ?? SEARCH_TIMEOUT_MS);
  const verifyWithinDeadline = limits.verifyWithinDeadline ?? true;
  const maximum = Math.min(
    limits.maxVisitedEntries ?? GLOB_MAX_VISITED_ENTRIES,
    GLOB_MAX_VISITED_ENTRIES,
  );
  const check = (checkDeadline = true) => {
    if (scope.signal.aborted) throw new FileSearchError('search-cancelled');
    if (checkDeadline && performance.now() >= deadline) throw new ScanLimit('time-limit');
  };
  const matcher = searchMatcher(input.pattern);
  const candidates: { path: string; mtimeMs: number; identity: string | undefined }[] = [];
  let visitedEntries = 0;
  let matchedFiles = 0;
  let reason: GlobResult['truncationReason'] = null;
  let root = '';
  const order = (a: (typeof candidates)[number], b: (typeof candidates)[number]) =>
    b.mtimeMs - a.mtimeMs || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  const consider = (path: string, mtimeMs: number, identity?: string) => {
    if (!matcher(relative(root, path).replaceAll('\\', '/'))) return;
    matchedFiles++;
    const candidate = { path, mtimeMs, identity };
    const index = candidates.findIndex((current) => order(candidate, current) < 0);
    candidates.splice(index < 0 ? candidates.length : index, 0, candidate);
    if (candidates.length > GLOB_MAX_RESULTS) candidates.pop();
  };

  try {
    check();
    root = await source.root();
    check();
    if ('batches' in source) {
      for await (const batch of source.batches(root, scope.signal, {
        maximum,
        deadline,
        excluded: SEARCH_VCS_DIRECTORIES,
      })) {
        visitedEntries = batch.visited;
        for (const entry of batch.entries) {
          check();
          consider(entry.path, entry.mtimeMs);
        }
        check();
        if (batch.status === 'entry-limit' || batch.status === 'time-limit')
          throw new ScanLimit(batch.status);
      }
    } else {
      // Team sessions enumerate pinned handles and verify the original identities.
      const walk = async (directory: string): Promise<void> => {
        check();
        const before = await source.inspect(root, directory);
        check();
        if (!before.isDirectory()) throw new FileSearchError('search-path-changed');
        for await (const entry of source.entries(root, directory)) {
          check();
          if (visitedEntries >= maximum) throw new ScanLimit('entry-limit');
          visitedEntries++;
          const path = join(directory, entry.name);
          if (entry.isSymbolicLink()) continue;
          if (entry.isDirectory()) {
            if (!SEARCH_VCS_DIRECTORIES.some((name) => name === entry.name)) await walk(path);
          } else if (entry.isFile()) {
            const info = await source.inspect(root, path);
            check();
            if (!info.isFile()) throw new FileSearchError('search-path-changed');
            consider(path, info.mtimeMs, info.identity);
          }
        }
        check();
        const after = await source.inspect(root, directory);
        check();
        if (!after.isDirectory()) throw new FileSearchError('search-path-changed');
      };
      await walk(root);
    }
  } catch (error) {
    if (scope.signal.aborted) throw new FileSearchError('search-cancelled');
    if (!(error instanceof ScanLimit)) throw searchFailure(error);
    if (error.reason === 'time-limit' && (verifyWithinDeadline || matchedFiles === 0))
      throw new FileSearchError('search-timeout');
    reason = error.reason;
  }

  const result: GlobResult = {
    type: 'glob',
    rootPath: root,
    files: [],
    visitedEntries,
    matchedFiles,
    scanComplete: reason === null,
    truncated: reason !== null,
    truncationReason: reason,
  };
  try {
    for (const candidate of candidates) {
      check(verifyWithinDeadline);
      const current = await source.inspect(root, candidate.path);
      check(verifyWithinDeadline);
      if (!current.isFile() || current.identity !== candidate.identity)
        throw new FileSearchError('search-path-changed');
      const path = source.display(candidate.path);
      const next = {
        ...result,
        files: [...result.files, path],
        truncated: true,
        truncationReason: result.truncationReason ?? 'byte-limit',
      };
      if (Buffer.byteLength(JSON.stringify(next)) > SEARCH_MAX_RESULT_BYTES) {
        result.truncated = true;
        result.truncationReason ??= 'byte-limit';
        break;
      }
      result.files.push(path);
    }
  } catch (error) {
    if (scope.signal.aborted) throw new FileSearchError('search-cancelled');
    if (!(error instanceof ScanLimit)) throw searchFailure(error);
    if (result.files.length === 0) throw new FileSearchError('search-timeout');
    result.scanComplete = false;
    result.truncated = true;
    result.truncationReason = 'time-limit';
  }
  if (scope.signal.aborted) throw new FileSearchError('search-cancelled');
  if (matchedFiles > result.files.length) {
    result.truncated = true;
    result.truncationReason ??= 'result-limit';
  }
  return globResultSchema.parse(result);
}
