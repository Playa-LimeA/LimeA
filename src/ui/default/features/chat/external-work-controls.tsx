import { useEffect, useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { DesktopApi } from '../../../../shared/contracts/app';
import type { ExternalWorkState } from '../../../../shared/contracts/external-agents';
import { Button } from '../../components/ui/button';
import { Item, ItemActions, ItemContent, ItemTitle } from '../../components/ui/item';

export function useExternalWork(
  services: DesktopApi,
  sessionId: string | null,
  active: boolean,
  running: boolean,
) {
  const [snapshot, setSnapshot] = useState<{
    sessionId: string;
    state: ExternalWorkState | null;
    failed: boolean;
  }>();
  const [refreshCount, setRefreshCount] = useState(0);

  useEffect(() => {
    if (!active || !sessionId) return;
    let disposed = false;
    let request = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = async () => {
      const current = ++request;
      clearTimeout(timer);
      try {
        const state = await services.getExternalWorkState(sessionId);
        if (disposed || current !== request) return;
        setSnapshot({ sessionId, state, failed: false });
        if (state && running) timer = setTimeout(() => void read(), 700);
      } catch {
        if (disposed || current !== request) return;
        setSnapshot((previous) => ({
          sessionId,
          state: previous?.sessionId === sessionId ? previous.state : null,
          failed: true,
        }));
        if (running) timer = setTimeout(() => void read(), 1000);
      }
    };
    const unsubscribe = services.onChatEvent((event) => {
      if (
        'sessionId' in event &&
        event.sessionId === sessionId &&
        ['run-finished', 'run-unconfirmed', 'session-inputs-changed'].includes(event.type)
      )
        void read();
    });
    void read();
    return () => {
      disposed = true;
      clearTimeout(timer);
      unsubscribe();
    };
  }, [active, refreshCount, running, services, sessionId]);

  const current = snapshot?.sessionId === sessionId ? snapshot : undefined;
  return {
    state: current?.state ?? null,
    checking: Boolean(sessionId && !current),
    failed: current?.failed ?? false,
    refresh: () => setRefreshCount((count) => count + 1),
  };
}

export function ExternalWorkActivity({
  engineName,
  activities,
}: {
  engineName: string;
  activities: ExternalWorkState['activities'];
}) {
  const { t } = useTranslation('shell');
  if (!activities?.length) return null;

  const latest = new Map<string, NonNullable<ExternalWorkState['activities']>[number]>();
  for (const activity of activities) {
    latest.delete(activity.id);
    latest.set(activity.id, activity);
  }
  const visible = [...latest.values()].slice(-5).reverse();
  return (
    <section className="chat-process external-work-activity">
      <h2 className="chat-process-summary">
        {t('chat.team.externalAgents.activityTitle', { agent: engineName })}
      </h2>
      <ul className="external-work-activity-list">
        {visible.map((activity) => (
          <li key={activity.id} className="external-work-activity-row">
            <span className="external-work-activity-summary" title={activity.summary}>
              {activity.summary}
            </span>
            <span className="external-work-activity-status">
              {t(`chat.team.externalAgents.activityStatus.${activity.status}`)}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function ExternalWorkApprovals({
  services,
  approvals,
  onReviewed,
}: {
  services: DesktopApi;
  approvals: ExternalWorkState['approvals'];
  onReviewed: () => void;
}) {
  const { t } = useTranslation('shell');
  const [pending, setPending] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  async function review(id: string) {
    if (pending) return;
    setPending(id);
    setFailed(false);
    try {
      await services.reviewExternalWorkApproval(id);
    } catch {
      setFailed(true);
    } finally {
      setPending(null);
      onReviewed();
    }
  }

  if (!approvals.length && !failed) return null;
  return (
    <div className="tool-approval-prompt" role="region" aria-label={t('chat.approvalRequests')}>
      {approvals.map((approval) => (
        <Item key={approval.id} size="sm" className="tool-approval-card">
          <ItemContent className="tool-approval-content">
            <ItemTitle className="tool-approval-title">
              <ShieldCheck aria-hidden="true" className="size-icon-sm" />
              {t('chat.team.externalAgents.approval')}
            </ItemTitle>
            <span className="tool-approval-target" data-external>
              {approval.summary}
            </span>
          </ItemContent>
          <ItemActions>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={pending !== null}
              onClick={() => void review(approval.id)}
            >
              {t('chat.team.externalAgents.reviewApproval')}
            </Button>
          </ItemActions>
        </Item>
      ))}
      {failed && <p role="alert">{t('chat.team.externalAgents.approvalFailed')}</p>}
    </div>
  );
}
