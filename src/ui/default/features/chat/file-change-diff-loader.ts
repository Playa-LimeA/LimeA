import type { DesktopApi } from '../../../../shared/contracts/app';
import type { FileChangeDiff } from '../../../../shared/contracts/file-change-diff';

interface DiffTask {
  path: string;
  promise: Promise<FileChangeDiff>;
  resolve: (value: FileChangeDiff) => void;
  reject: (reason: unknown) => void;
  state: 'queued' | 'running' | 'ready' | 'cancelled';
  consumers: number;
}

/** 轮次视图共享有界缓存和并发预算，虚拟文件行重挂载不重复请求。 */
export function createFileChangeDiffLoader(
  services: Pick<DesktopApi, 'getFileChangeDiff'>,
  identity: { sessionId: string; runId: string },
  ignoreWhitespace: boolean,
) {
  const cache = new Map<string, DiffTask>();
  const completed = new Set<string>();
  const queue: DiffTask[] = [];
  let running = 0;
  let disposed = false;
  const disposedError = () => new Error('file-change-view-disposed');
  const abortError = (signal: AbortSignal) =>
    signal.reason ?? new DOMException('File change request was aborted', 'AbortError');

  const cancelQueued = (task: DiffTask, reason: unknown) => {
    if (task.state !== 'queued') return;
    task.state = 'cancelled';
    const index = queue.indexOf(task);
    if (index >= 0) queue.splice(index, 1);
    if (cache.get(task.path) === task) cache.delete(task.path);
    task.reject(reason);
  };
  const subscribe = (task: DiffTask, signal?: AbortSignal): Promise<FileChangeDiff> => {
    task.consumers++;
    return new Promise((resolve, reject) => {
      let active = true;
      const release = () => {
        active = false;
        signal?.removeEventListener('abort', onAbort);
        task.consumers--;
        if (!task.consumers) cancelQueued(task, new Error('file-change-no-consumers'));
      };
      const onAbort = () => {
        if (!active || !signal) return;
        release();
        reject(abortError(signal));
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      // 每个消费者独立取消；底层任务和结果仍由同一路径的所有消费者共享。
      void task.promise.then(
        (value) => {
          if (!active) return;
          release();
          if (disposed) reject(disposedError());
          else resolve(value);
        },
        (error: unknown) => {
          if (!active) return;
          release();
          reject(error);
        },
      );
    });
  };
  const run = async (task: DiffTask) => {
    task.state = 'running';
    running++;
    try {
      const value = await services.getFileChangeDiff({
        ...identity,
        path: task.path,
        ignoreWhitespace,
      });
      if (disposed || cache.get(task.path) !== task) throw disposedError();
      if (
        value.sessionId !== identity.sessionId ||
        value.runId !== identity.runId ||
        value.path !== task.path
      )
        throw new Error('file-change-identity-mismatch');
      task.state = 'ready';
      completed.add(task.path);
      while (completed.size > 32) {
        const oldest = completed.values().next().value!;
        completed.delete(oldest);
        cache.delete(oldest);
      }
      task.resolve(value);
    } catch (error: unknown) {
      task.state = 'cancelled';
      if (cache.get(task.path) === task) cache.delete(task.path);
      task.reject(error);
    } finally {
      running--;
      pump();
    }
  };
  const pump = () => {
    while (!disposed && running < 2 && queue.length) void run(queue.shift()!);
  };
  return {
    load(path: string, signal?: AbortSignal): Promise<FileChangeDiff> {
      if (disposed) return Promise.reject(disposedError());
      if (signal?.aborted) return Promise.reject(abortError(signal));
      const cached = cache.get(path);
      if (cached) {
        if (completed.delete(path)) completed.add(path);
        return subscribe(cached, signal);
      }
      let resolveTask!: DiffTask['resolve'];
      let rejectTask!: DiffTask['reject'];
      const promise = new Promise<FileChangeDiff>((resolve, reject) => {
        resolveTask = resolve;
        rejectTask = reject;
      });
      // 最后一个消费者取消后任务仍可能失败，保持底层拒绝始终有处理者。
      void promise.catch(() => {});
      const task: DiffTask = {
        path,
        promise,
        resolve: resolveTask,
        reject: rejectTask,
        state: 'queued',
        consumers: 0,
      };
      cache.set(path, task);
      queue.push(task);
      const request = subscribe(task, signal);
      pump();
      return request;
    },
    dispose() {
      disposed = true;
      for (const task of cache.values()) {
        if (task.state === 'ready') continue;
        task.state = 'cancelled';
        task.reject(disposedError());
      }
      queue.length = 0;
      cache.clear();
      completed.clear();
    },
  };
}

export type FileChangeDiffLoader = ReturnType<typeof createFileChangeDiffLoader>;
