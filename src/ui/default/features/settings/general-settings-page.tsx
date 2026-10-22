import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { RefreshCw, ShieldCheck, SquareTerminal } from 'lucide-react';
import type { DesktopApi } from '../../../../shared/contracts/app';
import { AskSettingsSection } from './ask-settings-section';
import type { CommandSettings } from '../../../../shared/contracts/commands';
import { permissionModeSchema, type PermissionMode } from '../../../../shared/contracts/workspaces';
import { shellLabel, shellPriority } from '../../../../shared/commands/shell-choice';
import { Button } from '../../components/ui/button';
import { Select } from '../../components/ui/select';

export function GeneralSettingsPage({
  services,
  onDefaultPermissionChange,
}: {
  services: Pick<
    DesktopApi,
    | 'getCommandSettings'
    | 'saveCommandSettings'
    | 'saveDefaultPermission'
    | 'getAskSettings'
    | 'saveAskSettings'
  >;
  onDefaultPermissionChange?: (mode: PermissionMode) => void;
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
      setSettings(await services.getCommandSettings(true));
      setMessage('');
    } catch {
      setMessage(t('command.settings.refreshFailed'));
    } finally {
      setPending(false);
    }
  }
  async function savePermission(mode: PermissionMode) {
    setPending(true);
    setMessage('');
    try {
      const saved = await services.saveDefaultPermission(mode);
      onDefaultPermissionChange?.(saved);
      setSettings((current) => (current ? { ...current, defaultPermissionMode: saved } : current));
      setMessage(t('command.settings.permissionSaved'));
    } catch {
      setMessage(t('command.settings.saveFailed'));
    } finally {
      setPending(false);
    }
  }
  const unavailable =
    settings &&
    settings.selected !== 'auto' &&
    !settings.installations.some((item) => item.available && item.id === settings.selected);
  const installations = settings?.installations.filter((item) => item.available) ?? [];
  const shellOptions = [...new Set(installations.map(shellPriority))]
    .sort((a, b) => a - b)
    .flatMap((priority) => {
      const candidates = installations.filter((item) => shellPriority(item) === priority);
      const installation =
        candidates.find((item) => item.id === settings?.selected) ??
        candidates.find((item) => !item.reason) ??
        candidates[0];
      return installation
        ? [
            {
              value: installation.id,
              label: shellLabel(installation),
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
        <AskSettingsSection services={services} />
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
        {settings?.installations.some((item) => item.available && item.dialect === 'bash') && (
          <p className="command-setting-note">{t('command.settings.bashFullOnly')}</p>
        )}
        {settings?.restrictionReason && settings.selectedDialect !== 'bash' && (
          <p className="command-setting-note">{settings.restrictionReason}</p>
        )}
        {settings?.refreshFailed && (
          <p className="command-setting-note">{t('command.settings.refreshFailed')}</p>
        )}
        <h2 className="settings-preference-heading">
          <ShieldCheck aria-hidden="true" className="size-icon-md" />
          {t('command.settings.permissionSection')}
        </h2>
        <div className="settings-preference-group">
          <div className="command-setting-row">
            <div>
              <h3 id="default-permission-title">{t('command.settings.permissionTitle')}</h3>
              <p id="default-permission-description">
                {t('command.settings.permissionDescription')}
              </p>
            </div>
            <div className="command-setting-control">
              <Select
                value={settings?.defaultPermissionMode ?? 'auto'}
                disabled={pending || !settings}
                aria-labelledby="default-permission-title"
                aria-describedby="default-permission-description"
                onValueChange={(value) => void savePermission(permissionModeSchema.parse(value))}
                options={permissionModeSchema.options.map((mode) => ({
                  value: mode,
                  label: t(`chat.permission_${mode}`),
                  description: t(`chat.permissionHint_${mode}`),
                  ...(mode === 'full' ? { className: 'ui-select-item-full-access' } : {}),
                }))}
              />
            </div>
          </div>
        </div>
        <p role="status" className="command-setting-note">
          {message}
        </p>
      </div>
    </section>
  );
}
