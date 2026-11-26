import { opendir } from 'node:fs/promises';
import { searchGlob } from './glob-search.ts';
import { grepFiles } from './grep-search.ts';
import type { FileSearch } from '../../harness/ports/file-search.ts';
import { FileSearchError } from '../../harness/ports/file-search.ts';
import { displaySearchPath, inspectSearchEntry, resolveSearchTarget } from './search-path.ts';

export function createFileSearch(
  options: {
    timeoutMs?: number;
    maxVisitedEntries?: number;
    grepBinary?: () => Promise<string>;
  } = {},
): FileSearch {
  return {
    glob(input, scope) {
      return searchGlob(
        input,
        scope,
        {
          root: async () =>
            (await resolveSearchTarget(scope.approvedSearchPath ?? input.path ?? '.', scope, true))
              .path,
          async *entries(_root, directory) {
            yield* await opendir(directory);
          },
          inspect: inspectSearchEntry,
          display: (path) => displaySearchPath(scope.workspaceRoot, path),
        },
        // Work sessions still verify their partial matches after the traversal deadline.
        { ...options, verifyWithinDeadline: false },
      );
    },
    async grep(input, scope) {
      if (!options.grepBinary) throw new FileSearchError('search-engine-unavailable');
      return grepFiles(input, scope, options.grepBinary, options.timeoutMs);
    },
  };
}
