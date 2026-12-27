import { ScrapbookIcon } from '../../components/scrapbook-icon';
import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { RefreshCw } from 'lucide-react';
import type { DesktopApi } from '../../../../shared/contracts/app';
import type { AppUpdateAction, AppUpdateSnapshot } from '../../../../shared/contracts/app-updates';
import { Button } from '../../components/ui/button';

type UpdateServices = Pick<
  DesktopApi,
  'getAppUpdateState' | 'onAppUpdateStateChanged' | 'requestAppUpdate'
>;

function formatSize(bytes: number, language: string | undefined): string {
  const divisor = bytes >= 1_000_000 ? 1_000_000 : bytes >= 1_000 ? 1_000 : 1;
  const unit = divisor === 1_000_000 ? 'megabyte' : divisor === 1_000 ? 'kilobyte' : 'byte';
  return new Intl.NumberFormat(language, {
    style: 'unit',
    unit,
    maximumFractionDigits: 1,
  }).format(bytes / divisor);
}

export function AppUpdatesSettingsSection({ services }: { services: UpdateServices }) {
  const { t, i18n } = useTranslation('shell');
  const headingId = useId();
  const [snapshot, setSnapshot] = useState<AppUpdateSnapshot>();
  const [pending, setPending] = useState<AppUpdateAction | 'load'>();
  const [transportFailed, setTransportFailed] = useState(false);
  const [deferredVersion, setDeferredVersion] = useState<string>();
  const latestRequest = useRef<symbol>(undefined);

  function acceptState(next: AppUpdateSnapshot): void {
    setSnapshot((previous) => (!previous || next.revision >= previous.revision ? next : previous));
    setTransportFailed(false);
  }

  useEffect(() => {
    let active = true;
    let received = false;
    const accept = (state: AppUpdateSnapshot): void => {
      if (!active) return;
      received = true;
      acceptState(state);
    };
    const unsubscribe = services.onAppUpdateStateChanged(accept);
    void services.getAppUpdateState().then(accept, () => {
      if (active && !received) setTransportFailed(true);
    });
    return () => {
      active = false;
      unsubscribe();
      latestRequest.current = undefined;
    };
  }, [services]);

  async function request(action: AppUpdateAction | 'load'): Promise<void> {
    const requestId = Symbol();
    latestRequest.current = requestId;
    setPending(action);
    setTransportFailed(false);
    try {
      const next = await (action === 'load'
        ? services.getAppUpdateState()
        : services.requestAppUpdate(action));
      if (latestRequest.current === requestId) acceptState(next);
    } catch {
      if (latestRequest.current === requestId) setTransportFailed(true);
    } finally {
      if (latestRequest.current === requestId) setPending(undefined);
    }
  }

  const { phase, release, progress, error, lastInstall } = snapshot ?? {};
  const source = release?.source ?? snapshot?.source;
  const errorSource = error?.source ?? source;
  const downloading = phase === 'downloading' || phase === 'canceling';
  const canInstall =
    phase === 'ready' || (phase === 'error' && error?.stage === 'install' && !!release);
  const deferred = canInstall && release && release.version === deferredVersion;
  const showReleasePage = snapshot?.releasePageAvailable === true;
  const language = i18n.resolvedLanguage;
  const statusText =
    phase === 'unavailable' && !showReleasePage
      ? t('appUpdates.unavailableWithoutReleasePage')
      : phase
        ? t(`appUpdates.phase.${phase}`)
        : !transportFailed && t('appUpdates.loading');
  const statusTone =
    transportFailed || phase === 'error'
      ? 'error'
      : phase === 'current'
        ? 'success'
        : phase === 'ready'
          ? 'warning'
          : phase === 'available' ||
              phase === 'downloading' ||
              phase === 'canceling' ||
              phase === 'verifying' ||
              phase === 'installing'
            ? 'primary'
            : 'neutral';
  const loadingState = !snapshot && !transportFailed;

  let action: AppUpdateAction | 'load' | undefined;
  let actionLabel: string | undefined;
  if (canInstall && !deferred) {
    action = 'install';
    actionLabel = t('appUpdates.restartInstall');
  } else if (phase === 'downloading') {
    action = 'cancel';
    actionLabel = t('appUpdates.cancelDownload');
  } else if (
    phase === 'available' ||
    (phase === 'error' && error?.stage === 'download' && release)
  ) {
    action = 'download';
    actionLabel = t(phase === 'error' ? 'appUpdates.retryDownload' : 'appUpdates.download');
  } else if (
    (!snapshot && transportFailed) ||
    (phase === 'unavailable' && error?.stage === 'source')
  ) {
    action = 'load';
    actionLabel = t('appUpdates.retryLoad');
  } else if (phase === 'idle' || phase === 'current' || (phase === 'error' && !deferred)) {
    action = 'check';
    actionLabel = t(
      phase === 'error' || transportFailed ? 'appUpdates.retryCheck' : 'appUpdates.check',
    );
  }

  const actionPending = pending !== undefined && !(action === 'cancel' && pending === 'download');
  return (
    <>
      <h2 id={headingId} className="settings-preference-heading">
        <ScrapbookIcon name="retry-reply" fallback={RefreshCw} aria-hidden="true" />
        {t('appUpdates.title')}
      </h2>
      <div className="settings-preference-group" role="region" aria-labelledby={headingId}>
        <div className="command-setting-row">
          <div>
            <div className="app-update-summary">
              {snapshot && <span className="app-update-version">v{snapshot.currentVersion}</span>}
              {statusText && (
                <span className="app-update-status" data-tone={statusTone} role="status">
                  <span aria-hidden="true" className="app-update-status-dot" />
                  {statusText}
                </span>
              )}
            </div>
            {release && source && (
              <p>{t('appUpdates.source', { source: t(`settings.marketSource_${source}`) })}</p>
            )}
            {lastInstall && (
              <p role="status">{t(`appUpdates.lastInstall.${lastInstall.status}`, lastInstall)}</p>
            )}
            {error && (
              <p role="alert">
                {t(errorSource ? 'appUpdates.sourcedError' : 'appUpdates.errorMessage', {
                  reason: t(`appUpdates.errorCode.${error.code}`),
                  operation: t(`appUpdates.errorStage.${error.stage}`),
                  source: errorSource ? t(`settings.marketSource_${errorSource}`) : '',
                })}
              </p>
            )}
            {transportFailed && <p role="alert">{t('appUpdates.transportFailed')}</p>}
          </div>
          <div className="app-update-actions">
            {action && actionLabel && (
              <Button
                variant={action === 'install' || action === 'download' ? 'default' : 'outline'}
                disabled={actionPending}
                onClick={() => void request(action)}
              >
                {(action === 'check' || action === 'load') && (
                  <ScrapbookIcon
                    name="retry-reply"
                    fallback={RefreshCw}
                    aria-hidden="true"
                    className={pending === action ? 'size-icon-sm animate-spin' : 'size-icon-sm'}
                  />
                )}
                {actionLabel}
              </Button>
            )}
            {loadingState && (
              <Button variant="outline" disabled>
                <ScrapbookIcon
                  name="retry-reply"
                  fallback={RefreshCw}
                  aria-hidden="true"
                  className="size-icon-sm"
                />
                {t('appUpdates.check')}
              </Button>
            )}
            {canInstall && release && !deferred && (
              <Button
                variant="ghost"
                disabled={actionPending}
                onClick={() => setDeferredVersion(release.version)}
              >
                {t('appUpdates.later')}
              </Button>
            )}
            {deferred && (
              <Button variant="outline" onClick={() => setDeferredVersion(undefined)}>
                {t('appUpdates.showPending')}
              </Button>
            )}
            {showReleasePage && (
              <Button
                variant="ghost"
                disabled={
                  pending !== undefined ||
                  downloading ||
                  phase === 'verifying' ||
                  phase === 'installing'
                }
                onClick={() => void request('openRelease')}
              >
                {t(release ? 'appUpdates.releaseNotes' : 'appUpdates.releasePage')}
              </Button>
            )}
          </div>
        </div>
        {release && !deferred && (
          <div className="command-setting-row app-update-release">
            <div>
              <h3>{t('appUpdates.newVersion', { version: release.version })}</h3>
              <p>
                {t('appUpdates.releaseDetails', {
                  date: new Intl.DateTimeFormat(language, { dateStyle: 'medium' }).format(
                    new Date(release.releaseDate),
                  ),
                  size: formatSize(release.size, language),
                })}
              </p>
              {release.notes && <p className="whitespace-pre-wrap">{release.notes}</p>}
            </div>
          </div>
        )}
        {downloading && (
          <div className="command-setting-row">
            <div>
              <progress
                className="block w-full accent-primary"
                aria-label={t('appUpdates.progressLabel')}
                {...(progress?.total && progress.total > 0
                  ? { max: progress.total, value: Math.min(progress.transferred, progress.total) }
                  : {})}
              />
              {progress && (
                <p>
                  {progress.total === null
                    ? t('appUpdates.progressTransferred', {
                        transferred: formatSize(progress.transferred, language),
                      })
                    : t('appUpdates.progressTotal', {
                        transferred: formatSize(progress.transferred, language),
                        total: formatSize(progress.total, language),
                      })}
                </p>
              )}
            </div>
          </div>
        )}
      </div>
    </>
  );
}
