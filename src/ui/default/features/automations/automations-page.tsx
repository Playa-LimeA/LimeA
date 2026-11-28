import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { DesktopApi } from '../../../../shared/contracts/app';
import type { Automation } from '../../../../shared/contracts/automations.ts';
import { Button } from '../../components/ui/button';
import { useTeamCompany } from '../team/team-company-store';
import { useAutomations } from './use-automations';
import { AutomationList } from './automation-list';
import { AutomationDetail } from './automation-detail';
import { AutomationEdit, type AutomationDraft } from './automation-edit';

export type AutomationsView =
  | { mode: 'list' }
  | { mode: 'detail'; automationId: string }
  | { mode: 'edit'; automation: Automation | null; draft?: AutomationDraft | undefined };

/** 三个视图共享后台快照；编辑期间保留进入时的配置基线。 */
export function AutomationsPage({
  services,
  active,
  requested,
  onOpenOwner,
  onOpenGroupMessage,
  onOpenSession,
}: {
  services: DesktopApi;
  active: boolean;
  requested: { id: string } | null;
  onOpenOwner: (id: string) => void;
  onOpenGroupMessage: (roomId: string, messageId: string) => void;
  onOpenSession(sessionId: string): void;
}) {
  const { t } = useTranslation('shell');
  const { company } = useTeamCompany();
  const { items, error, refresh, accept, remove } = useAutomations(services, active);
  const [view, setView] = useState<AutomationsView>({ mode: 'list' });
  const editorLeave = useRef<((next: () => void) => void) | null>(null);
  useEffect(() => {
    if (!requested) return;
    const open = () => setView({ mode: 'detail', automationId: requested.id });
    if (editorLeave.current) editorLeave.current(open);
    else open();
  }, [requested]);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, [active]);
  const targetId =
    view.mode === 'detail'
      ? view.automationId
      : view.mode === 'edit'
        ? view.automation?.automationId
        : null;
  const target = targetId ? items?.find((item) => item.automationId === targetId) : null;
  if (targetId && !items && !error) return <p role="status">{t('chat.automations.loading')}</p>;
  if (targetId && !target)
    return (
      <div className="automations-page">
        <div className="automations-content automations-unavailable" role="status">
          <h1>{t('chat.automations.unavailable')}</h1>
          <Button onClick={() => setView({ mode: 'list' })}>{t('chat.automations.back')}</Button>
          <Button variant="ghost" onClick={() => void refresh()}>
            {t('chat.automations.retry')}
          </Button>
        </div>
      </div>
    );
  if (view.mode === 'edit')
    return (
      <AutomationEdit
        leaveRef={editorLeave}
        key={view.automation?.automationId ?? 'new'}
        active={active}
        automation={view.automation}
        creating={view.automation == null}
        draft={view.draft}
        now={now}
        services={services}
        onBack={() =>
          setView(
            view.automation
              ? { mode: 'detail', automationId: view.automation.automationId }
              : { mode: 'list' },
          )
        }
        onSaved={(automation) => {
          accept(automation);
          setView({ mode: 'detail', automationId: automation.automationId });
        }}
      />
    );
  if (view.mode === 'detail' && target)
    return (
      <AutomationDetail
        key={target.automationId}
        automation={target}
        services={services}
        active={active}
        error={error}
        onRefresh={() => void refresh()}
        onChanged={accept}
        onBack={() => setView({ mode: 'list' })}
        onEdit={() => setView({ mode: 'edit', automation: target })}
        onDeleted={() => {
          remove(target.automationId);
          setView({ mode: 'list' });
        }}
        onOpenOwner={onOpenOwner}
        onOpenGroupMessage={onOpenGroupMessage}
        onOpenSession={onOpenSession}
      />
    );
  return (
    <AutomationList
      items={items}
      error={error}
      now={now}
      groupNames={new Map(company?.departments.map(({ id, name }) => [id, name]))}
      onRefresh={() => void refresh()}
      onOpen={(automationId) => setView({ mode: 'detail', automationId })}
      onCreate={(draft) => setView({ mode: 'edit', automation: null, draft })}
    />
  );
}
