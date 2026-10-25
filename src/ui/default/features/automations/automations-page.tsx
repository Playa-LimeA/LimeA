import { useEffect, useState } from 'react';
import type { DesktopApi } from '../../../../shared/contracts/app';
import { useAutomations } from './use-automations';
import { AutomationList } from './automation-list';
import { AutomationEdit, type AutomationDraft } from './automation-edit';

export type AutomationsView =
  | { mode: 'list' }
  | { mode: 'edit'; automationId: string | null; draft?: AutomationDraft | undefined };

/**
 * 定时任务管理页：列表与编辑两个内部视图。
 * 入口在主导航侧边栏（原占位按钮），点开即创建导向：空列表直接展示模板与新建。
 */
export function AutomationsPage({
  services,
  active,
  onOpenSession,
}: {
  services: DesktopApi;
  active: boolean;
  onOpenSession: (sessionId: string) => void;
}) {
  const { items, error, refresh } = useAutomations(services, active);
  const [view, setView] = useState<AutomationsView>({ mode: 'list' });
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    // 相对时间（“2 小时后”）随时间推进，与数据轮询同频即可。
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, [active]);

  if (view.mode === 'edit') {
    const editing =
      view.automationId == null
        ? null
        : (items?.find((item) => item.automationId === view.automationId) ?? null);
    return (
      <AutomationEdit
        active={active}
        automation={editing}
        creating={view.automationId == null}
        draft={view.draft}
        now={now}
        services={services}
        onBack={() => setView({ mode: 'list' })}
        onSaved={(automationId) => {
          void refresh();
          setView({ mode: 'edit', automationId });
        }}
        onDeleted={() => {
          void refresh();
          setView({ mode: 'list' });
        }}
        onOpenSession={onOpenSession}
      />
    );
  }

  return (
    <AutomationList
      active={active}
      error={error}
      items={items}
      now={now}
      services={services}
      onRefresh={() => void refresh()}
      onEdit={(automationId) => setView({ mode: 'edit', automationId, draft: undefined })}
      onCreate={(draft) => setView({ mode: 'edit', automationId: null, draft: draft ?? undefined })}
    />
  );
}
