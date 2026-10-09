import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { AppInfo, DesktopApi, StartupState } from '../../../shared/contracts/app';

export function StartupPage({ services }: { services: DesktopApi }) {
  const { t, i18n } = useTranslation('shell');
  const [info, setInfo] = useState<AppInfo>();
  const [error, setError] = useState<string>();
  const [startup, setStartup] = useState<StartupState>();

  useEffect(() => {
    let active = true;
    const acceptState = (state: StartupState): void => {
      if (active) setStartup((previous) => !previous || state.revision >= previous.revision ? state : previous);
    };
    const unsubscribe = services.onStartupStateChanged(acceptState);
    void services.getStartupState().then(acceptState).catch((cause: unknown) => {
      if (active) setError(cause instanceof Error ? cause.message : String(cause));
    });
    void services.getAppInfo().then((value) => {
      if (active) setInfo(value);
    }).catch((cause: unknown) => {
      if (active) setError(cause instanceof Error ? cause.message : String(cause));
    });
    return () => { active = false; unsubscribe(); };
  }, [services]);

  const quitting = startup?.phase === 'quitting';
  const heading = quitting ? t('startup.quitting')
    : error || startup?.phase === 'failed' ? t('startup.connectionFailed')
    : info && startup?.phase === 'shell-ready' ? t('startup.ready') : t('startup.connecting');

  return (
    <main className="startup-page">
      <header className="startup-header">
        <div className="startup-brand">LimeA</div>
        <select disabled={quitting} aria-label={t('language.label')} value={i18n.resolvedLanguage} onChange={(event) => { void i18n.changeLanguage(event.target.value); }}>
          <option value="zh-CN">简体中文</option>
          <option value="en-US">English</option>
        </select>
      </header>
      <section className="startup-content" aria-labelledby="startup-title">
        <p className="startup-eyebrow">{t('startup.stage')}</p>
        <h1 id="startup-title">{heading}</h1>
        <p className="startup-description">{quitting ? t('startup.quittingDescription') : error ?? t('startup.description')}</p>
        {error && !quitting && <button onClick={() => window.location.reload()}>{t('recovery.reload')}</button>}
        {info && (
          <dl className="startup-versions">
            <div><dt>{t('startup.application')}</dt><dd>{info.name} {info.version}</dd></div>
            <div><dt>Electron</dt><dd>{info.versions.electron}</dd></div>
            <div><dt>Node.js</dt><dd>{info.versions.node}</dd></div>
            <div><dt>Chromium</dt><dd>{info.versions.chrome}</dd></div>
          </dl>
        )}
        <p className="startup-footnote">{t('startup.footnote')}</p>
      </section>
    </main>
  );
}
