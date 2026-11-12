/**
 * 让一个不支持取消的异步操作在信号中止时立即以中止原因拒绝；原操作本身不会被停止。
 * 只依赖标准 Promise 与 AbortSignal，主进程、后台与渲染进程都可使用。
 */
export async function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) throw signal.reason;
  let onAbort: (() => void) | undefined;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    return await Promise.race([promise, aborted]);
  } finally {
    if (onAbort) signal.removeEventListener('abort', onAbort);
  }
}
