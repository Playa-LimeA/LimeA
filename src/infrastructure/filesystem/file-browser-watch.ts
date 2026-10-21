import { watch, type FSWatcher } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';

type Listener = { change: (event: string, path: string) => void; error: (error: unknown) => void };
interface SharedWatch {
  watcher: FSWatcher;
  listeners: Set<Listener>;
  closed: Promise<void>;
}

/** Node 单目录原生监听不预先枚举/逐项 stat；归一化只做有界失效，不复制完整文件监控框架。 */
export function createBrowserWatchRegistry() {
  const watches = new Map<string, SharedWatch>();
  const closing = new Set<Promise<void>>();
  return {
    acquire(path: string, listener: Listener) {
      let entry = watches.get(path);
      if (!entry) {
        const listeners = new Set<Listener>();
        const watcher = watch(
          path,
          { recursive: false, persistent: false, encoding: 'utf8' },
          (event, filename) => {
            const actual = filename ? resolve(path, filename) : path;
            const difference = relative(path, actual);
            if (isAbsolute(difference) || difference === '..' || difference.startsWith(`..${sep}`))
              return;
            for (const item of listeners) item.change(filename ? event : 'unknown', actual);
          },
        );
        const closed = new Promise<void>((resolveClosed) => watcher.once('close', resolveClosed));
        entry = { watcher, listeners, closed };
        watches.set(path, entry);
        watcher.on('error', (error) => {
          for (const item of listeners) item.error(error);
        });
      }
      const owned = entry;
      owned.listeners.add(listener);
      let released = false;
      return {
        ready: Promise.resolve(true),
        release: async () => {
          if (released) return;
          released = true;
          owned.listeners.delete(listener);
          if (owned.listeners.size) return;
          if (watches.get(path) === owned) watches.delete(path);
          closing.add(owned.closed);
          owned.watcher.close();
          try {
            await owned.closed;
          } finally {
            closing.delete(owned.closed);
          }
        },
      };
    },
    count: () => watches.size,
    async dispose() {
      const owned = [...watches.values()];
      watches.clear();
      for (const entry of owned) entry.watcher.close();
      await Promise.allSettled([...owned.map((entry) => entry.closed), ...closing]);
    },
  };
}
