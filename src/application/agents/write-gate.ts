/** 保守的宿主写入串行入口。任意命令可能访问工作区之外，因此首版全局串行。 */
export function createAgentWriteGate() {
  let busy = false;
  const queue: Array<() => void> = [];
  const notify = () => {
    for (const wake of queue.splice(0)) wake();
  };
  return {
    async acquire(signal: AbortSignal): Promise<() => void> {
      while (busy) {
        signal.throwIfAborted();
        await new Promise<void>((resolve) => {
          const wake = () => {
            signal.removeEventListener('abort', wake);
            const index = queue.indexOf(wake);
            if (index >= 0) queue.splice(index, 1);
            resolve();
          };
          queue.push(wake);
          signal.addEventListener('abort', wake, { once: true });
          if (signal.aborted) wake();
        });
      }
      signal.throwIfAborted();
      busy = true;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        busy = false;
        notify();
      };
    },
  };
}
