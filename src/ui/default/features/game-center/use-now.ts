import { useEffect, useState } from 'react';

/** 当前时间，按整分钟刷新；状态栏与时钟小组件共用。 */
export function useNow(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const schedule = (): void => {
      const current = new Date();
      setNow(current);
      timer = setTimeout(
        schedule,
        60_000 - (current.getSeconds() * 1000 + current.getMilliseconds()),
      );
    };
    timer = setTimeout(schedule, 60_000 - (Date.now() % 60_000));
    return () => clearTimeout(timer);
  }, []);
  return now;
}
