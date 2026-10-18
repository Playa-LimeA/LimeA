import { opendir } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { searchMatcher } from './search-pattern.ts';
import { grepFiles } from './grep-search.ts';
import type { FileSearch, FileSearchScope } from '../../harness/ports/file-search.ts';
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
import {
  displaySearchPath,
  inspectSearchEntry,
  resolveSearchTarget,
  searchFailure,
} from './search-path.ts';

class ScanLimit extends Error {
  readonly reason: 'time-limit' | 'entry-limit';
  constructor(reason: 'time-limit' | 'entry-limit') {
    super(reason);
    this.reason = reason;
  }
}
export function createFileSearch(
  options: {
    timeoutMs?: number;
    maxVisitedEntries?: number;
    grepBinary?: () => Promise<string>;
  } = {},
): FileSearch {
  return {
    async glob(input: GlobInput, scope: FileSearchScope): Promise<GlobResult> {
      const deadline = performance.now() + (options.timeoutMs ?? SEARCH_TIMEOUT_MS);
      const maximum = Math.min(
        options.maxVisitedEntries ?? GLOB_MAX_VISITED_ENTRIES,
        GLOB_MAX_VISITED_ENTRIES,
      );
      const check = () => {
        if (scope.signal.aborted) throw new FileSearchError('search-cancelled');
        if (performance.now() >= deadline) throw new ScanLimit('time-limit');
      };
      const matcher = searchMatcher(input.pattern);
      const candidates: { path: string; mtimeMs: number }[] = [];
      let visitedEntries = 0,
        matchedFiles = 0;
      let reason: GlobResult['truncationReason'] = null;
      let root = '';
      const order = (a: (typeof candidates)[number], b: (typeof candidates)[number]) =>
        b.mtimeMs - a.mtimeMs || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
      try {
        root = (
          await resolveSearchTarget(scope.approvedSearchPath ?? input.path ?? '.', scope, true)
        ).path;
        const walk = async (directory: string): Promise<void> => {
          check();
          if (!(await inspectSearchEntry(root, directory)).isDirectory())
            throw new FileSearchError('search-path-changed');
          const handle = await opendir(directory);
          for await (const entry of handle) {
            check();
            if (visitedEntries >= maximum) throw new ScanLimit('entry-limit');
            visitedEntries++;
            const path = join(directory, entry.name);
            if (entry.isSymbolicLink()) continue;
            if (entry.isDirectory()) {
              if (!SEARCH_VCS_DIRECTORIES.some((name) => name === entry.name)) await walk(path);
            } else if (entry.isFile()) {
              const info = await inspectSearchEntry(root, path);
              check();
              if (!info.isFile()) throw new FileSearchError('search-path-changed');
              const relativePath = relative(root, path).replaceAll('\\', '/');
              if (!matcher(relativePath)) continue;
              matchedFiles++;
              const candidate = { path, mtimeMs: info.mtimeMs };
              const index = candidates.findIndex((current) => order(candidate, current) < 0);
              candidates.splice(index < 0 ? candidates.length : index, 0, candidate);
              if (candidates.length > GLOB_MAX_RESULTS) candidates.pop();
            }
          }
          check();
          await inspectSearchEntry(root, directory);
        };
        await walk(root);
      } catch (error) {
        if (!(error instanceof ScanLimit)) throw searchFailure(error);
        if (error.reason === 'time-limit' && matchedFiles === 0)
          throw new FileSearchError('search-timeout');
        reason = error.reason;
      }
      if (scope.signal.aborted) throw new FileSearchError('search-cancelled');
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
      for (const candidate of candidates) {
        await inspectSearchEntry(root, candidate.path);
        const path = displaySearchPath(scope.workspaceRoot, candidate.path);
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
      if (matchedFiles > result.files.length) {
        result.truncated = true;
        result.truncationReason ??= 'result-limit';
      }
      return globResultSchema.parse(result);
    },
    async grep(input, scope) {
      if (!options.grepBinary) throw new FileSearchError('search-engine-unavailable');
      return grepFiles(input, scope, options.grepBinary, options.timeoutMs);
    },
  };
}
