import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowUpRight, RefreshCw, Trash2 } from 'lucide-react';
import type { DesktopApi } from '../../../../shared/contracts/app';
import type { AutomationRun, AutomationRunPage } from '../../../../shared/contracts/automations.ts';
import { Button } from '../../components/ui/button';
import { formatDateTime } from './automation-format';

type Cursor = NonNullable<AutomationRunPage['nextCursor']>;
export function AutomationRuns({
  services,
  automationId,
  scope,
  groupRoomId,
  active,
  refreshVersion,
  onOpenRun,
}: {
  services: DesktopApi;
  automationId: string;
  scope: 'work' | 'private' | 'group';
  groupRoomId?: string | undefined;
  active: boolean;
  refreshVersion: number;
  onOpenRun(run: AutomationRun): void;
}) {
  const { t } = useTranslation('shell');
  const [page, setPage] = useState<AutomationRunPage | null>(null);
  const [cursors, setCursors] = useState<Cursor[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [busy, setBusy] = useState(false);
  const deleting = useRef(false);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const cursor = cursors.at(-1);
  useEffect(() => {
    if (!active) return;
    let current = true;
    let requestId = 0;
    setPage(null);
    setConfirmDelete(null);
    const load = async () => {
      const id = ++requestId;
      try {
        const result = await services.listAutomationRuns({
          automationId,
          limit: 8,
          ...(cursor ? { before: cursor } : {}),
        });
        if (current && id === requestId) {
          setPage(result);
          setError(null);
        }
      } catch {
        if (current && id === requestId) setError(t('chat.automations.runs.errorUnavailable'));
      }
    };
    void load();
    const onFocus = () => void load();
    const timer = window.setInterval(onFocus, 30_000);
    window.addEventListener('focus', onFocus);
    const off = groupRoomId
      ? services.onTeamGroupChanged((change) => {
          if (change.roomId === groupRoomId && (change.plans || change.departments)) void load();
        })
      : undefined;
    return () => {
      current = false;
      off?.();
      window.clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    };
  }, [services, automationId, active, cursor, refreshVersion, reload, t, groupRoomId]);
  const deleteRun = async (runId: string) => {
    if (deleting.current) return;
    deleting.current = true;
    setBusy(true);
    try {
      await services.deleteAutomationRun(runId);
      if (page?.items.length === 1 && cursors.length > 0) setCursors((stack) => stack.slice(0, -1));
      else setReload((value) => value + 1);
      setConfirmDelete(null);
    } catch {
      setError(t('chat.automations.actionFailed'));
    } finally {
      deleting.current = false;
      setBusy(false);
    }
  };
  return (
    <div className="automations-runs" aria-busy={page == null && !error}>
      <div className="automations-history-toolbar">
        <Button
          size="sm"
          variant="ghost"
          disabled={busy}
          onClick={() => setReload((value) => value + 1)}
        >
          <RefreshCw />
          {t('chat.automations.refresh')}
        </Button>
      </div>
      {error && (
        <p className="automations-action-error" role="alert">
          {error}
        </p>
      )}
      {!page && !error && (
        <p className="automations-muted" role="status">
          {t('chat.automations.loading')}
        </p>
      )}
      {page?.items.length === 0 && (
        <p className="automations-muted">{t('chat.automations.runs.empty')}</p>
      )}
      {page?.items.map((run) => (
        <article className="automations-run" key={run.runId}>
          <div className="automations-run-body">
            <div className="automations-run-heading">
              <time>{formatDateTime(run.scheduledAt ?? run.createdAt)}</time>
              <span
                className={
                  run.outcome === 'failed' || run.dispatchStatus === 'failed_to_dispatch'
                    ? 'automations-action-error'
                    : 'automations-muted'
                }
              >
                {run.outcome != null
                  ? t(`chat.automations.runs.outcome.${run.outcome}`)
                  : scope !== 'work' && run.dispatchStatus === 'claimed'
                    ? t(
                        scope === 'group'
                          ? 'chat.team.groupChat.scheduleQueued'
                          : 'chat.team.reminderQueued',
                      )
                    : t(`chat.automations.runs.dispatch.${run.dispatchStatus}`)}
              </span>
            </div>
            <p className="automations-muted">{t(`chat.automations.runs.trigger.${run.trigger}`)}</p>
            {run.error && <p className="automations-run-error">{run.error}</p>}
          </div>
          <div className="automations-run-actions">
            {(scope === 'group' ? run.groupMessageId : run.sessionId) && (
              <Button variant="ghost" size="sm" onClick={() => onOpenRun(run)}>
                {t(
                  scope === 'group'
                    ? 'chat.team.groupChat.openScheduledGroup'
                    : 'chat.automations.runs.openSession',
                )}
                <ArrowUpRight />
              </Button>
            )}
            {run.dispatchStatus === 'claimed' ||
            run.outcome === 'running' ||
            run.pendingRetry ? null : confirmDelete === run.runId ? (
              <>
                <Button
                  variant="destructive"
                  size="sm"
                  disabled={busy}
                  onClick={() => void deleteRun(run.runId)}
                >
                  {t('chat.automations.deleteConfirm')}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => setConfirmDelete(null)}
                >
                  {t('chat.automations.cancel')}
                </Button>
              </>
            ) : (
              <Button
                variant="ghost"
                size="icon-sm"
                disabled={busy}
                aria-label={t('chat.automations.deleteRun')}
                title={t('chat.automations.deleteRun')}
                onClick={() => setConfirmDelete(run.runId)}
              >
                <Trash2 />
              </Button>
            )}
          </div>
        </article>
      ))}
      {(cursors.length > 0 || page?.nextCursor) && (
        <div className="automations-runs-pager">
          <Button
            size="sm"
            variant="ghost"
            disabled={busy || cursors.length === 0}
            onClick={() => setCursors((stack) => stack.slice(0, -1))}
          >
            {t('chat.automations.runs.prevPage')}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={busy || !page?.nextCursor}
            onClick={() => {
              if (page?.nextCursor) setCursors((stack) => [...stack, page.nextCursor!]);
            }}
          >
            {t('chat.automations.runs.nextPage')}
          </Button>
        </div>
      )}
    </div>
  );
}
