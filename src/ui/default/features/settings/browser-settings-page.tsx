import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { BrowserApi, BrowserSettings } from '../../../../shared/contracts/browser';
import { Button } from '../../components/ui/button';
import { Switch } from '../../components/ui/switch';
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '../../components/ui/dialog';

export function BrowserSettingsPage({ services }: { services: BrowserApi }) {
  const { t } = useTranslation('shell');
  const [settings, setSettings] = useState<BrowserSettings>();
  const [pending, setPending] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [notice, setNotice] = useState('');
  const [clearError, setClearError] = useState('');
  useEffect(() => {
    let current = true;
    void services
      .browserRequest({ action: 'settings' })
      .then((reply) => {
        if (current) setSettings(reply.settings);
      })
      .catch(() => {
        if (current) setNotice(t('browser.failed'));
      });
    return () => {
      current = false;
    };
  }, [services, t]);
  async function save(
    value: BrowserSettings,
    message: 'browser.saved' | 'browser.sensitiveSaved' = 'browser.sensitiveSaved',
  ) {
    setPending(true);
    setNotice('');
    try {
      const reply = await services.browserRequest({
        action: 'save-settings',
        settings: value,
      });
      setSettings(reply.settings);
      setNotice(t(message));
    } catch {
      setNotice(t('browser.failed'));
    } finally {
      setPending(false);
    }
  }
  async function clear() {
    setPending(true);
    setNotice('');
    setClearError('');
    try {
      await services.browserRequest({ action: 'clear-cookies' });
      setConfirm(false);
      setNotice(t('browser.cleared'));
    } catch {
      setClearError(t('browser.clearFailed'));
    } finally {
      setPending(false);
    }
  }
  return (
    <section className="settings-page">
      <div className="settings-page-content">
        <header className="settings-page-header">
          <h1>{t('browser.title')}</h1>
          <p>{t('browser.description')}</p>
        </header>
        <div className="command-setting-row">
          <div>
            <label htmlFor="browser-isolate">{t('browser.isolate')}</label>
            <p>{t('browser.isolateHint')}</p>
          </div>
          <Switch
            id="browser-isolate"
            checked={settings?.isolateSessions ?? false}
            disabled={!settings || pending}
            onCheckedChange={(value) =>
              settings && void save({ ...settings, isolateSessions: value }, 'browser.saved')
            }
          />
        </div>
        <div className="command-setting-row">
          <div>
            <h2>{t('browser.sensitiveTitle')}</h2>
            <p>{t('browser.sensitiveHint')}</p>
          </div>
        </div>
        <div className="command-setting-row">
          <div>
            <label htmlFor="browser-human-assistance">{t('browser.requireHumanAssistance')}</label>
            <p>{t('browser.humanAssistanceHint')}</p>
          </div>
          <Switch
            id="browser-human-assistance"
            checked={settings?.requireHumanAssistance ?? true}
            disabled={!settings || pending}
            onCheckedChange={(value) =>
              settings && void save({ ...settings, requireHumanAssistance: value })
            }
          />
        </div>
        {(
          [
            ['passwords', 'browser.passwordAccess', 'browser.passwordHint'],
            ['verificationCodes', 'browser.codeAccess', 'browser.codeHint'],
            ['payments', 'browser.paymentAccess', 'browser.paymentHint'],
          ] as const
        ).map(([key, label, hint]) => (
          <div className="command-setting-row" key={key}>
            <div>
              <label htmlFor={`browser-sensitive-${key}`}>{t(label)}</label>
              <p>{t(hint)}</p>
            </div>
            <Switch
              id={`browser-sensitive-${key}`}
              checked={settings?.sensitiveActions[key] ?? false}
              disabled={!settings || pending}
              onCheckedChange={(value) =>
                settings &&
                void save({
                  ...settings,
                  sensitiveActions: { ...settings.sensitiveActions, [key]: value },
                })
              }
            />
          </div>
        ))}
        <div className="command-setting-row">
          <div>
            <h2>{t('browser.cookies')}</h2>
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
        {notice && <p role="status">{notice}</p>}
        <Dialog
          open={confirm}
          onOpenChange={(value) => {
            if (!pending) setConfirm(value);
          }}
        >
          <DialogContent>
            <DialogTitle>{t('browser.clearCookies')}</DialogTitle>
            <DialogDescription>{t('browser.clearConfirm')}</DialogDescription>
            {clearError && <p role="alert">{clearError}</p>}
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
