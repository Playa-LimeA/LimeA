import { useCallback, useEffect, useRef, useState } from 'react';
import type { DesktopApi } from '../../../../shared/contracts/app';
import type { Automation } from '../../../../shared/contracts/automations.ts';

/**
 * 定时任务列表的触发式快照：
 * 页面打开、窗口重新获得焦点、每次变更后各刷新一次；
 * 页面可见期间每 30 秒轮询，让「下次运行/上次结果」不需要手动刷新。
 * 上限 20 条，全量拉取没有分页压力。
 */
const POLL_INTERVAL_MS = 30_000;

export function useAutomations(services: DesktopApi, active: boolean) {
  const [items, setItems] = useState<Automation[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const requestId = useRef(0);

  const refresh = useCallback(async () => {
    const current = ++requestId.current;
    try {
      const next = await services.listAutomations();
      if (current === requestId.current) {
        setItems(next);
        setError(null);
      }
    } catch {
      // 读取失败保留上一次结果；没有旧结果时给出可重试的空态。
      if (current === requestId.current) setError('load-failed');
    }
  }, [services]);

  useEffect(() => {
    if (!active) return;
    void refresh();
    const onFocus = () => void refresh();
    window.addEventListener('focus', onFocus);
    const timer = window.setInterval(() => void refresh(), POLL_INTERVAL_MS);
    return () => {
      window.removeEventListener('focus', onFocus);
      window.clearInterval(timer);
    };
  }, [active, refresh]);

  const accept = (automation: Automation) => {
    requestId.current += 1;
    setError(null);
    setItems((current) => {
      const previous = current ?? [];
      return previous.some((item) => item.automationId === automation.automationId)
        ? previous.map((item) =>
            item.automationId === automation.automationId ? automation : item,
          )
        : [automation, ...previous];
    });
  };
  const remove = (automationId: string) => {
    requestId.current += 1;
    setItems((current) => current?.filter((item) => item.automationId !== automationId) ?? null);
  };
  return { items, error, refresh, accept, remove };
}
