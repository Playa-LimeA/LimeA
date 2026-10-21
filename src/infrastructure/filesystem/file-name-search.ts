import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { setImmediate as yieldTask } from 'node:timers/promises';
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
  paths: string[];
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
  let liveChildren = 0;
  let disposed = false;

  function scan(key: string, root: string): Scan {
    const job: Scan = {
      consumers: new Set(),
      stopping: false,
      invalidated: false,
      promise: undefined!,
    };
    scans.set(key, job);
    job.promise = (async (): Promise<Index> => {
      const engine = await resolveEngine();
      if (job.stopping || disposed) throw new FileBrowserError('cancelled');
      return new Promise<Index>((resolveIndex, reject) => {
        const child = runtime.spawn
          ? runtime.spawn(engine, FILE_NAME_SEARCH_ARGS, root)
          : spawn(engine, FILE_NAME_SEARCH_ARGS, { cwd: root, windowsHide: true, stdio: 'pipe' });
        job.child = child;
        liveChildren++;
        const paths: string[] = [];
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
          let start = 0,
            end: number;
          while ((end = input.indexOf(0, start)) >= 0) {
            let path: string;
            try {
              path = new TextDecoder('utf-8', { fatal: true })
                .decode(input.subarray(start, end))
                .replace(/^\.\//, '');
              if (process.platform === 'win32') path = path.replaceAll('\\', '/');
            } catch {
              stop('io');
              break;
            }
            start = end + 1;
            if (!relativePathSchema.safeParse(path).success) continue;
            const length = Buffer.byteLength(path);
            if (paths.length >= 200_000) {
              stop('candidate-limit');
              break;
            }
            if (bytes + length > 32 * 1024 * 1024) {
              stop('byte-limit');
              break;
            }
            paths.push(path);
            bytes += length;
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
            [...cache.values()].reduce((sum, item) => sum + item.paths.length, 0) > 200_000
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
    index: Index,
    query: string,
    scope: string | undefined,
    signal: AbortSignal,
  ): Promise<FileSearchResult> {
    const normalized = query.toLowerCase();
    const selected: { path: string; tier: number; position: number }[] = [];
    const compare = (a: (typeof selected)[number], b: (typeof selected)[number]) =>
      a.tier - b.tier ||
      a.position - b.position ||
      a.path.length - b.path.length ||
      (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
    for (let indexPath = 0; indexPath < index.paths.length; indexPath++) {
      if (indexPath % 2048 === 0) {
        signal.throwIfAborted();
        await yieldTask();
      }
      const path = index.paths[indexPath]!;
      if (scope && scope !== '.' && !path.startsWith(scope + '/')) continue;
      const basename = path.slice(path.lastIndexOf('/') + 1).toLowerCase();
      const namePosition = basename.indexOf(normalized);
      const pathPosition = path.toLowerCase().indexOf(normalized);
      if (pathPosition < 0) continue;
      const item = {
        path,
        tier: basename === normalized ? 0 : namePosition === 0 ? 1 : namePosition > 0 ? 2 : 3,
        position: namePosition >= 0 ? namePosition : pathPosition,
      };
      let low = 0,
        high = selected.length;
      while (low < high) {
        const mid = (low + high) >>> 1;
        if (compare(item, selected[mid]!) < 0) high = mid;
        else low = mid + 1;
      }
      if (low < 200) {
        selected.splice(low, 0, item);
        if (selected.length > 200) selected.pop();
      }
    }
    let bytes = 0;
    const results = selected.flatMap((item) => {
      bytes += Buffer.byteLength(JSON.stringify(item.path)) + 1;
      return bytes <= 256 * 1024 - 8192 ? [item.path] : [];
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
        return match(cached, query, scope, signal);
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
        return await match(index, query, scope, signal);
      } finally {
        signal.removeEventListener('abort', onAbort);
        release();
        if (owned.stopping && !owned.consumers.size) await owned.promise.catch(() => {});
      }
    },
    invalidate(key: string, removed?: string) {
      const job = scans.get(key);
      if (job) job.invalidated = true;
      const index = cache.get(key);
      if (index) {
        index.stale = true;
        if (removed)
          index.paths = index.paths.filter(
            (path) => path !== removed && !path.startsWith(removed + '/'),
          );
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
      for (const job of scans.values()) {
        job.stopping = true;
        job.child?.kill();
      }
      await Promise.allSettled([...scans.values()].map((job) => job.promise));
      cache.clear();
    },
  };
}
