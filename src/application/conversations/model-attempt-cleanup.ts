import type { ModelAttemptStore } from '../../harness/ports/model-attempt-store.ts';

/** 生命周期统一调度；短事务分批清理，只删除已终结运行的过期诊断正文。 */
export function createModelAttemptCleanup(
  store: ModelAttemptStore,
  onError: (error: unknown) => void,
) {
  let closed = false;
  let again = false;
  let pending: ReturnType<typeof setTimeout> | undefined;
  let interval: ReturnType<typeof setInterval> | undefined;
  let work: Promise<void> | undefined;
  const schedule = () => {
    if (closed) return;
    if (work) {
      again = true;
      return;
    }
    if (pending) return;
    pending = setTimeout(() => {
      pending = undefined;
      work = (async () => {
        try {
          while (!closed) {
            if ((await store.pruneModelAttemptBodies({ now: Date.now(), limit: 100 })) < 100) break;
            await new Promise((resolve) => setTimeout(resolve, 0));
          }
        } catch (error) {
          try {
            onError(error);
          } catch {
            /* 维护诊断失败不能影响模型或退出。 */
          }
        }
      })().finally(() => {
        work = undefined;
        if (again) {
          again = false;
          schedule();
        }
      });
    }, 0);
    pending.unref();
  };
  return {
    start() {
      if (closed || interval) return;
      schedule();
      interval = setInterval(schedule, 60 * 60 * 1000);
      interval.unref();
    },
    schedule,
    async dispose() {
      closed = true;
      if (pending) clearTimeout(pending);
      if (interval) clearInterval(interval);
      await work;
    },
  };
}
