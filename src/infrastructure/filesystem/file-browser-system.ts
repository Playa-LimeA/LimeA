import { stat } from 'node:fs/promises';
import type { FileBrowserSystem } from '../../application/ports/file-browser-system.ts';
import {
  browserFailure,
  browserRootIdentity,
  fileIdentity,
  inspectBrowserExternalTarget,
  readBrowserDirectory,
  readBrowserPreview,
  relativeBrowserPath,
  resolveBrowserPath,
} from './file-browser-io.ts';
import { createBrowserWatchRegistry } from './file-browser-watch.ts';
import { createFileHighlighter } from './file-highlight.ts';
import { createFileLineIndex, createFileSeekQueue } from './file-line-seek.ts';
import { createFileNameSearch } from './file-name-search.ts';

/** 实现应用层 `FileBrowserSystem` 端口，组合现有的读取、监听、高亮、搜索与按行定位模块。 */
export function createFileBrowserSystem(options: {
  highlightWorkerPath: string;
  searchResourcesDirectory?: string | undefined;
}): FileBrowserSystem {
  const watches = createBrowserWatchRegistry();
  const highlighter = createFileHighlighter(options.highlightWorkerPath);
  const search = createFileNameSearch(options.searchResourcesDirectory);
  const lineIndex = createFileLineIndex();
  const seekQueue = createFileSeekQueue();
  return {
    failure: browserFailure,
    rootIdentity: browserRootIdentity,
    relativePath: relativeBrowserPath,
    resolvePath: resolveBrowserPath,
    pathIdentity: async (path) => fileIdentity(await stat(path)),
    inspectExternalTarget: inspectBrowserExternalTarget,
    readDirectory: readBrowserDirectory,
    async readPreview(root, requested, position, signal, { owner, ...rest } = {}) {
      const lease =
        rest.location && owner !== undefined ? await seekQueue.acquire(owner, signal) : undefined;
      try {
        return await readBrowserPreview(root, requested, position, signal, {
          ...rest,
          lineIndex,
          ...(lease === 'queue-timeout' ? { seekLimited: 'queue-timeout' as const } : {}),
        });
      } finally {
        if (typeof lease === 'function') lease();
      }
    },
    acquireWatch: (path, listener) => watches.acquire(path, listener),
    highlight: (preview, signal) => highlighter.highlight(preview, signal),
    searchNames: (key, root, query, scope, signal, attached) =>
      search.search(key, root, query, scope, signal, attached),
    invalidateSearch: (key, removed) => search.invalidate(key, removed),
    diagnostics: () => ({
      physicalWatchers: watches.count(),
      highlightWorkers: highlighter.count(),
      ...lineIndex.diagnostics(),
      ...seekQueue.diagnostics(),
      ...search.diagnostics(),
    }),
    async dispose() {
      await Promise.all([watches.dispose(), highlighter.dispose(), search.dispose()]);
      lineIndex.clear();
    },
  };
}
