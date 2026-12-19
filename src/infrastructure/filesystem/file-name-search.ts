import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createNameIndex, matchNames, type NameIndex } from '../../native/workspace-search.ts';
import {
  FileBrowserError,
  relativePathSchema,
  type FileSearchResult,
} from '../../shared/contracts/files.ts';
import { createRipgrepResolver } from './ripgrep-runtime.ts';

const EXCLUDED = [
  '.git',
  '.svn',
  '.hg',
  '.bzr',
  '.jj',
  '.sl',
  'node_modules',
  'dist',
  'build',
  'out',
  'coverage',
];
export const FILE_NAME_SEARCH_ARGS = [
  '--files',
  '--null',
  '--no-config',
  '--hidden',
  '--no-require-git',
  '--no-ignore-parent',
  '--no-ignore-global',
  '--no-follow',
  '--color',
  'never',
  ...EXCLUDED.flatMap((name) => ['--glob', `!${name}/**`, '--glob', `!**/${name}/**`]),
];
interface Index {
  paths: NameIndex;
  count: number;
  bytes: number;
  builtAt: number;
  stale: boolean;
  kind: FileSearchResult['kind'];
  reason?: FileSearchResult['reason'];
}
interface Scan {
  consumers: Set<symbol>;
  promise: Promise<Index>;
  child?: ChildProcessWithoutNullStreams;
  stopping: boolean;
  invalidated: boolean;
  removed: Set<string>;
}

/** 候选扫描按工作区共享；signal 只移除当前消费者，最后一名退出才终止进程。 */
export function createFileNameSearch(
  resourcesDirectory?: string,
  runtime: {
    resolveEngine?: () => Promise<string>;
    spawn?: (engine: string, args: string[], root: string) => ChildProcessWithoutNullStreams;
  } = {},
) {
  const resolveEngine = runtime.resolveEngine ?? createRipgrepResolver(resourcesDirectory);
  const scans = new Map<string, Scan>();
  const cache = new Map<string, Index>();
  const shutdown = new AbortController();
  const queries = new Set<{
    key: string;
    index: Index;
    removed: Set<string>;
    task: Promise<string[]>;
  }>();
  let liveChildren = 0;
  let disposed = false;

  function scan(key: string, root: string): Scan {
    const job: Scan = {
      consumers: new Set(),
      stopping: false,
      invalidated: false,
      removed: new Set(),
      promise: undefined!,
    };
    scans.set(key, job);
    job.promise = (async (): Promise<Index> => {
      const engine = await resolveEngine();
      if (job.stopping || disposed) throw new FileBrowserError('cancelled');
      const paths = createNameIndex();
      return new Promise<Index>((resolveIndex, reject) => {
        const child = runtime.spawn
          ? runtime.spawn(engine, FILE_NAME_SEARCH_ARGS, root)
          : spawn(engine, FILE_NAME_SEARCH_ARGS, { cwd: root, windowsHide: true, stdio: 'pipe' });
        job.child = child;
        liveChildren++;
        const decoder = new TextDecoder('utf-8', { fatal: true });
        let count = 0;
        let bytes = 0,
          carry = Buffer.alloc(0),
          stderr = '',
          reason: FileSearchResult['reason'];
        const stop = (why: FileSearchResult['reason']) => {
          reason ??= why;
          job.stopping = true;
          child.kill();
        };
        const timer = setTimeout(() => stop('time-limit'), 15_000);
        child.stdout.on('data', (chunk: Buffer) => {
          if (reason || job.stopping) return;
          const input = carry.length ? Buffer.concat([carry, chunk]) : chunk;
          const batch: string[] = [];
          let start = 0,
            end: number;
          while ((end = input.indexOf(0, start)) >= 0) {
            let path: string;
            try {
              path = decoder.decode(input.subarray(start, end)).replace(/^\.\//, '');
              if (process.platform === 'win32') path = path.replaceAll('\\', '/');
            } catch {
              stop('io');
              break;
            }
            start = end + 1;
            if (!relativePathSchema.safeParse(path).success) continue;
            const length = Buffer.byteLength(path);
            if (count >= 200_000) {
              stop('candidate-limit');
              break;
            }
            if (bytes + length > 32 * 1024 * 1024) {
              stop('byte-limit');
              break;
            }
            batch.push(path);
            count++;
            bytes += length;
          }
          if (batch.length) {
            const joined = batch.join('\0');
            try {
              paths.append(joined, joined.toLowerCase());
            } catch {
              stop('io');
            }
          }
          carry = Buffer.from(input.subarray(start));
          if (carry.length > 32768) stop('io');
        });
        child.stderr.on('data', (data: Buffer) => {
          if (stderr.length < 4096) stderr += data.toString('utf8').slice(0, 4096 - stderr.length);
        });
        let spawnError = false;
        child.once('error', () => {
          spawnError = true;
        });
        child.once('close', (code) => {
          clearTimeout(timer);
          liveChildren--;
          if (spawnError) return reject(new FileBrowserError('io-failed'));
          if (job.stopping && !reason) return reject(new FileBrowserError('cancelled'));
          if (code !== 0 && code !== 1 && !reason) {
            // rg 无结构化 OS 错误；只识别明确诊断，其余保守归 io，不依赖英文唯一文案。
            reason = /EACCES|EPERM|os error (?:5|13)\b|系统错误\s*5\b/.test(stderr)
              ? 'permission'
              : 'io';
          }
          if (carry.length && !reason) reason = 'io';
          resolveIndex({
            paths,
            count,
            bytes,
            builtAt: Date.now(),
            stale: false,
            kind: reason ? 'partial' : 'complete',
            ...(reason ? { reason } : {}),
          });
        });
      });
    })()
      .then((index) => {
        index.stale ||= job.invalidated;
        if (!disposed && index.kind === 'complete') {
          cache.delete(key);
          cache.set(key, index);
          while (
            cache.size > 2 ||
            [...cache.values()].reduce((sum, item) => sum + item.bytes, 0) > 32 * 1024 * 1024 ||
            [...cache.values()].reduce((sum, item) => sum + item.count, 0) > 200_000
          )
            cache.delete(cache.keys().next().value!);
        }
        return index;
      })
      .finally(() => {
        if (scans.get(key) === job) scans.delete(key);
      });
    void job.promise.catch(() => {});
    return job;
  }

  async function match(
    key: string,
    index: Index,
    query: string,
    scope: string | undefined,
    signal: AbortSignal,
    removed = new Set<string>(),
  ): Promise<FileSearchResult> {
    const task = matchNames(index.paths, query, scope, AbortSignal.any([signal, shutdown.signal]));
    const active = { key, index, removed, task };
    queries.add(active);
    let selected: string[];
    try {
      selected = await task;
    } finally {
      queries.delete(active);
    }
    let bytes = 0;
    const results = selected.flatMap((path) => {
      for (const deleted of removed) {
        if (path === deleted || path.startsWith(deleted + '/')) return [];
      }
      bytes += Buffer.byteLength(JSON.stringify(path)) + 1;
      return bytes <= 256 * 1024 - 8192 ? [path] : [];
    });
    return {
      results,
      builtAt: index.builtAt,
      freshness: index.stale ? 'stale' : 'fresh',
      kind: index.kind,
      ...(index.reason ? { reason: index.reason } : {}),
    };
  }

  return {
    async search(
      key: string,
      root: string,
      query: string,
      scope: string | undefined,
      signal: AbortSignal,
      attached?: () => void,
    ): Promise<FileSearchResult> {
      signal.throwIfAborted();
      if (disposed) throw new FileBrowserError('view-closed');
      const cached = cache.get(key);
      if (cached && !cached.stale && Date.now() - cached.builtAt < 30_000) {
        cache.delete(key);
        cache.set(key, cached);
        attached?.();
        return match(key, cached, query, scope, signal);
      }
      let job = scans.get(key);
      if (job?.stopping) {
        await job.promise.catch(() => {});
        signal.throwIfAborted();
        job = scans.get(key);
      }
      job ??= scan(key, root);
      const owned = job;
      const consumer = Symbol();
      owned.consumers.add(consumer);
      attached?.();
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        owned.consumers.delete(consumer);
        if (!owned.consumers.size && scans.get(key) === owned) {
          owned.stopping = true;
          owned.child?.kill();
        }
      };
      const aborted = Promise.withResolvers<never>();
      const onAbort = () => {
        release();
        aborted.reject(new FileBrowserError('cancelled'));
      };
      signal.addEventListener('abort', onAbort, { once: true });
      if (signal.aborted) onAbort();
      try {
        const index = await Promise.race([owned.promise, aborted.promise]);
        return await match(key, index, query, scope, signal, owned.removed);
      } finally {
        signal.removeEventListener('abort', onAbort);
        release();
        if (owned.stopping && !owned.consumers.size) await owned.promise.catch(() => {});
      }
    },
    invalidate(key: string, removed?: string) {
      const job = scans.get(key);
      if (job) {
        job.invalidated = true;
        if (removed) job.removed.add(removed);
      }
      const index = cache.get(key);
      if (index) index.stale = true;
      // An in-flight reader can still hold a previous index after cache eviction.
      for (const reader of queries) {
        if (reader.key !== key) continue;
        reader.index.stale = true;
        if (removed) reader.removed.add(removed);
      }
    },
    diagnostics: () => ({
      rgChildren: liveChildren,
      scans: scans.size,
      consumers: [...scans.values()].reduce((sum, item) => sum + item.consumers.size, 0),
      candidateBytes: [...cache.values()].reduce((sum, item) => sum + item.bytes, 0),
    }),
    async dispose() {
      disposed = true;
      shutdown.abort(new FileBrowserError('cancelled'));
      for (const job of scans.values()) {
        job.stopping = true;
        job.child?.kill();
      }
      await Promise.allSettled([
        ...[...scans.values()].map((job) => job.promise),
        ...[...queries].map((reader) => reader.task),
      ]);
      cache.clear();
    },
  };
}
