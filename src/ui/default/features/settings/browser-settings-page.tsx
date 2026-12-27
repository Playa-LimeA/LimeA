import { useEffect, useState } from 'react';
import { Cookie, Globe2, ShieldCheck } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { ScrapbookIcon } from '../../components/scrapbook-icon';
import type { BrowserApi, BrowserSettings } from '../../../../shared/contracts/browser';
import { Button } from '../../components/ui/button';
import { Select } from '../../components/ui/select';
import { Switch } from '../../components/ui/switch';
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '../../components/ui/dialog';
import './browser-settings-page.css';

type Section = 'behavior' | 'permissions' | 'data' | 'load';
type Feedback = { section: Section; message: string; error: boolean };

export function BrowserSettingsPage({ services }: { services: BrowserApi }) {
  const { t } = useTranslation('shell');
  const [settings, setSettings] = useState<BrowserSettings>();
  const [pending, setPending] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [feedback, setFeedback] = useState<Feedback>();
  const [clearError, setClearError] = useState('');
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let current = true;
    setFeedback(undefined);
    void services
      .browserRequest({ action: 'settings' })
      .then((reply) => {
        if (current) setSettings(reply.settings);
      })
      .catch(() => {
        if (current)
          setFeedback({ section: 'load', message: t('browser.settingsLoadFailed'), error: true });
      });
    return () => {
      current = false;
    };
  }, [services, t, revision]);
  async function save(value: BrowserSettings, section: Section) {
    setPending(true);
    setFeedback(undefined);
    try {
      const reply = await services.browserRequest({ action: 'save-settings', settings: value });
      setSettings(reply.settings);
    } catch {
      setFeedback({ section, message: t('browser.settingsSaveFailed'), error: true });
    } finally {
      setPending(false);
    }
  }
  async function clear() {
    setPending(true);
    setFeedback(undefined);
    setClearError('');
    try {
      await services.browserRequest({ action: 'clear-cookies' });
      setConfirm(false);
      setFeedback({ section: 'data', message: t('browser.cleared'), error: false });
    } catch {
      setClearError(t('browser.clearFailed'));
    } finally {
      setPending(false);
    }
  }
  const errorFor = (section: Section) =>
    feedback?.error && feedback.section === section ? (
      <p className="browser-settings-feedback" role="alert" data-error="true">
        {feedback.message}
      </p>
    ) : null;
  return (
    <section className="settings-page browser-settings-page">
      <div className="settings-page-content">
        <header className="settings-page-header browser-settings-header">
          <h1>{t('browser.title')}</h1>
          <p>{t('browser.description')}</p>
        </header>
        {feedback?.section === 'load' && feedback.error && (
          <div className="browser-settings-load-error">
            {errorFor('load')}
            <Button variant="outline" onClick={() => setRevision((value) => value + 1)}>
              {t('browser.retry')}
            </Button>
          </div>
        )}
        <section className="browser-settings-section" aria-labelledby="browser-behavior-title">
          <h2 id="browser-behavior-title" className="settings-preference-heading">
            <ScrapbookIcon name="browser-behavior" fallback={Globe2} aria-hidden="true" />
            {t('browser.behaviorTitle')}
          </h2>
          <div
            className="settings-preference-group browser-settings-group"
            aria-busy={!settings && !feedback?.error}
          >
            <div className="command-setting-row browser-settings-row browser-settings-login">
              <div>
                <label htmlFor="browser-isolate">{t('browser.loginMode')}</label>
                <p id="browser-isolate-hint">{t('browser.loginModeHint')}</p>
              </div>
              <Select
                id="browser-isolate"
                value={settings ? (settings.isolateSessions ? 'isolated' : 'shared') : undefined}
                placeholder={t('browser.settingsLoading')}
                aria-describedby="browser-isolate-hint"
                disabled={!settings || pending}
                options={[
                  { value: 'shared', label: t('browser.loginShared') },
                  { value: 'isolated', label: t('browser.loginIsolated') },
                ]}
                onValueChange={(value) =>
                  settings &&
                  void save({ ...settings, isolateSessions: value === 'isolated' }, 'behavior')
                }
              />
            </div>
            <div className="command-setting-row browser-settings-row">
              <div>
                <label htmlFor="browser-human-assistance">
                  {t('browser.requireHumanAssistance')}
                </label>
                <p id="browser-human-assistance-hint">{t('browser.humanAssistanceHint')}</p>
              </div>
              <Switch
                id="browser-human-assistance"
                aria-describedby="browser-human-assistance-hint"
                checked={settings?.requireHumanAssistance ?? true}
                disabled={!settings || pending}
                onCheckedChange={(value) =>
                  settings && void save({ ...settings, requireHumanAssistance: value }, 'behavior')
                }
              />
            </div>
          </div>
          {errorFor('behavior')}
        </section>
        <section className="browser-settings-section" aria-labelledby="browser-permissions-title">
          <div className="browser-settings-section-heading">
            <h2 id="browser-permissions-title" className="settings-preference-heading">
              <ScrapbookIcon name="web-permission" fallback={ShieldCheck} aria-hidden="true" />
              {t('browser.sensitiveTitle')}
            </h2>
            <p>{t('browser.sensitiveHint')}</p>
          </div>
          <div className="settings-preference-group browser-settings-group">
            {(
              [
                ['passwords', 'browser.passwordAccess', 'browser.passwordHint'],
                ['verificationCodes', 'browser.codeAccess', 'browser.codeHint'],
                ['payments', 'browser.paymentAccess', 'browser.paymentHint'],
              ] as const
            ).map(([key, label, hint]) => (
              <div className="command-setting-row browser-settings-row" key={key}>
                <div>
                  <label htmlFor={`browser-sensitive-${key}`}>{t(label)}</label>
                  <p id={`browser-sensitive-${key}-hint`}>{t(hint)}</p>
                </div>
                <Switch
                  id={`browser-sensitive-${key}`}
                  aria-describedby={`browser-sensitive-${key}-hint`}
                  checked={settings?.sensitiveActions[key] ?? false}
                  disabled={!settings || pending}
                  onCheckedChange={(value) =>
                    settings &&
                    void save(
                      {
                        ...settings,
                        sensitiveActions: { ...settings.sensitiveActions, [key]: value },
                      },
                      'permissions',
                    )
                  }
                />
              </div>
            ))}
          </div>
          <p className="browser-settings-note">{t('browser.sensitiveNote')}</p>
          {errorFor('permissions')}
        </section>
        <section className="browser-settings-section" aria-labelledby="browser-data-title">
          <h2 id="browser-data-title" className="settings-preference-heading">
            <ScrapbookIcon name="site-data" fallback={Cookie} aria-hidden="true" />
            {t('browser.cookies')}
          </h2>
          <div className="settings-preference-group browser-settings-group">
            <div className="command-setting-row browser-settings-row browser-settings-cookie-row">
              <div>
                <h3>{t('browser.cookieLabel')}</h3>
                <p>{t('browser.cookieHint')}</p>
              </div>
              <Button
                variant="outline"
                disabled={pending || !settings}
                onClick={() => {
                  setClearError('');
                  setConfirm(true);
                }}
              >
                {t('browser.clearCookies')}
              </Button>
            </div>
          </div>
          {feedback?.section === 'data' && (
            <p className="browser-settings-feedback" role="status">
              {feedback.message}
            </p>
          )}
        </section>
        <Dialog
          open={confirm}
          onOpenChange={(value) => {
            if (!pending) setConfirm(value);
          }}
        >
          <DialogContent>
            <DialogTitle>{t('browser.clearCookies')}</DialogTitle>
            <DialogDescription>{t('browser.clearConfirm')}</DialogDescription>
            {clearError && (
              <p role="alert" className="browser-settings-feedback" data-error="true">
                {clearError}
              </p>
            )}
            <DialogFooter>
              <Button variant="outline" disabled={pending} onClick={() => setConfirm(false)}>
                {t('browser.cancel')}
              </Button>
              <Button variant="destructive" disabled={pending} onClick={() => void clear()}>
                {pending ? t('browser.clearing') : t('browser.clearCookies')}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
    </section>
  );
}
