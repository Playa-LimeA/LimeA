import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { RefreshCw, SquareTerminal } from 'lucide-react';
import type { ChatApi } from '../../../../shared/contracts/chat';
import type { CommandSettings } from '../../../../shared/contracts/commands';
import { Button } from '../../components/ui/button';
import { Select } from '../../components/ui/select';

export function GeneralSettingsPage({
  services,
}: {
  services: Pick<ChatApi, 'getCommandSettings' | 'saveCommandSettings'>;
}) {
  const { t } = useTranslation('shell');
  const [settings, setSettings] = useState<CommandSettings | null>(null);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState('');
  useEffect(() => {
    let current = true;
    void services
      .getCommandSettings()
      .then((value) => {
        if (current) setSettings(value);
      })
      .catch(() => {
        if (current) setMessage(t('command.settings.readFailed'));
      });
    return () => {
      current = false;
    };
  }, [services, t]);
  async function save(selected: string) {
    setPending(true);
    setMessage('');
    try {
      setSettings(await services.saveCommandSettings(selected));
      setMessage(t('command.settings.saved'));
    } catch {
      setMessage(t('command.settings.saveFailed'));
    } finally {
      setPending(false);
    }
  }
  async function refresh() {
    setPending(true);
    try {
      setSettings(await services.getCommandSettings());
      setMessage('');
    } catch {
      setMessage(t('command.settings.refreshFailed'));
    } finally {
      setPending(false);
    }
  }
  const unavailable =
    settings &&
    settings.selected !== 'auto' &&
    !settings.installations.some((item) => item.available && item.id === settings.selected);
  const installations = settings?.installations.filter((item) => item.available) ?? [];
  const shellOptions = (['bash', 'zsh', 'pwsh', 'cmd'] as const).flatMap((dialect) => {
    const candidates = installations.filter((item) => item.dialect === dialect);
    const installation =
      candidates.find((item) => item.id === settings?.selected) ??
      (dialect === 'pwsh'
        ? candidates.find((item) => !item.reason && Number.parseInt(item.version, 10) >= 7)
        : undefined) ??
      candidates[0];
    return installation
      ? [
          {
            value: installation.id,
            label: { bash: 'Bash', zsh: 'Zsh', pwsh: 'PowerShell', cmd: 'CMD' }[dialect],
          },
        ]
      : [];
  });
  return (
    <section className="settings-page">
      <div className="settings-page-content">
        <header className="settings-page-header">
          <h1>{t('settings.general')}</h1>
        </header>
        <h2 className="settings-preference-heading">
          <SquareTerminal aria-hidden="true" className="size-icon-md" />
          {t('command.settings.section')}
        </h2>
        <div className="settings-preference-group">
          <div className="command-setting-row">
            <div>
              <h3 id="command-shell-title">{t('command.settings.title')}</h3>
              <p id="command-shell-description">{t('command.settings.description')}</p>
            </div>
            <div className="command-setting-control">
              <Select
                key={unavailable ? 'unavailable' : 'available'}
                value={unavailable ? undefined : (settings?.selected ?? 'auto')}
                placeholder={t('command.settings.unavailable')}
                disabled={pending || !settings}
                aria-labelledby="command-shell-title"
                aria-describedby="command-shell-description"
                onValueChange={(value) => void save(value)}
                options={[{ value: 'auto', label: t('command.settings.auto') }, ...shellOptions]}
              />
              <Button
                variant="ghost"
                size="icon"
                disabled={pending}
                onClick={() => void refresh()}
                aria-label={t('command.settings.refresh')}
              >
                <RefreshCw className="size-icon-md" />
              </Button>
            </div>
          </div>
        </div>
        {settings?.installations.length === 0 && (
          <p className="command-setting-note">{t('command.settings.none')}</p>
        )}
        {settings?.restrictionReason && (
          <p className="command-setting-note">{settings.restrictionReason}</p>
        )}
        <p role="status" className="command-setting-note">
          {message}
        </p>
      </div>
    </section>
  );
}
