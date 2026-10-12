import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { AppInfo, DesktopApi, StartupState } from '../../../shared/contracts/app';
import { Select } from './ui/select';

export function StartupPage({ services }: { services: DesktopApi }) {
  const { t, i18n } = useTranslation('shell');
  const [info, setInfo] = useState<AppInfo>();
  const [error, setError] = useState<string>();
  const [startup, setStartup] = useState<StartupState>();

  useEffect(() => {
    let active = true;
    const acceptState = (state: StartupState): void => {
      if (active)
        setStartup((previous) =>
          !previous || state.revision >= previous.revision ? state : previous,
        );
    };
    const unsubscribe = services.onStartupStateChanged(acceptState);
    void services
      .getStartupState()
      .then(acceptState)
      .catch((cause: unknown) => {
        if (active) setError(cause instanceof Error ? cause.message : String(cause));
      });
    void services
      .getAppInfo()
      .then((value) => {
        if (active) setInfo(value);
      })
      .catch((cause: unknown) => {
        if (active) setError(cause instanceof Error ? cause.message : String(cause));
      });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [services]);

  const quitting = startup?.phase === 'quitting';
  const databaseLabels = {
    opening: t('startup.databaseOpening'),
    'waiting-for-lock': t('startup.databaseWaiting'),
    checking: t('startup.databaseChecking'),
    'backing-up': t('startup.databaseBackingUp'),
    migrating: t('startup.databaseMigrating'),
    committing: t('startup.databaseCommitting'),
    recovering: t('startup.databaseRecovering'),
    ready: t('startup.description'),
    failed: t('startup.connectionFailed'),
  };
  const databaseDescription =
    startup?.phase === 'starting' && startup.database
      ? databaseLabels[startup.database.phase]
      : undefined;
  const heading = quitting
    ? t('startup.quitting')
    : error || startup?.phase === 'failed'
      ? t('startup.connectionFailed')
      : info && startup?.phase === 'shell-ready'
        ? t('startup.ready')
        : t('startup.connecting');

  return (
    <main className="startup-page">
      <header className="startup-header">
        <div className="startup-brand">LimeA</div>
        <div className="startup-language-select">
          <Select
            aria-label={t('language.label')}
            disabled={quitting}
            onValueChange={(value) => {
              void i18n.changeLanguage(value);
            }}
            options={[
              { value: 'zh-CN', label: '简体中文' },
              { value: 'en-US', label: 'English' },
            ]}
            value={i18n.resolvedLanguage ?? 'zh-CN'}
          />
        </div>
      </header>
      <section className="startup-content" aria-labelledby="startup-title">
        <p className="startup-eyebrow">{t('startup.stage')}</p>
        <h1 id="startup-title">{heading}</h1>
        <p className="startup-description" aria-live="polite">
          {quitting
            ? t('startup.quittingDescription')
            : (error ?? databaseDescription ?? t('startup.description'))}
        </p>
        {error && !quitting && (
          <button onClick={() => window.location.reload()}>{t('recovery.reload')}</button>
        )}
        {info && (
          <dl className="startup-versions">
            <div>
              <dt>{t('startup.application')}</dt>
              <dd>
                {info.name} {info.version}
              </dd>
            </div>
            <div>
              <dt>Electron</dt>
              <dd>{info.versions.electron}</dd>
            </div>
            <div>
              <dt>Node.js</dt>
              <dd>{info.versions.node}</dd>
            </div>
            <div>
              <dt>Chromium</dt>
              <dd>{info.versions.chrome}</dd>
            </div>
          </dl>
        )}
        <p className="startup-footnote">{t('startup.footnote')}</p>
      </section>
    </main>
  );
}
