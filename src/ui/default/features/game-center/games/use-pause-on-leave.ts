import { useEffect, useRef } from 'react';

/**
 * 离开对局页面（回主屏或返回开局页）时暂停这一局。
 *
 * 开发模式的 StrictMode 会在挂载后立刻模拟一次卸载再挂载；直接在清理函数里暂停的话，
 * 一开局就会被暂停。所以清理时先排到下一轮任务，如果紧接着又挂载上了就取消，
 * 只有真正卸载才发出暂停。
 */
export function usePauseOnLeave(pause: () => void): void {
  const latest = useRef(pause);
  latest.current = pause;
  const pending = useRef<number | undefined>(undefined);
  useEffect(() => {
    window.clearTimeout(pending.current);
    pending.current = undefined;
    return () => {
      pending.current = window.setTimeout(() => latest.current(), 0);
    };
  }, []);
}
