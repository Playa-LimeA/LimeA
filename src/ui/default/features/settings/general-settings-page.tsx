import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ScrapbookIcon } from '../../components/scrapbook-icon';
import { Download, RefreshCw, SquareTerminal } from 'lucide-react';
import type { DesktopApi } from '../../../../shared/contracts/app';
import type { CommandSettings } from '../../../../shared/contracts/commands';
import type { ModelServiceVendor, ModelSettingsView } from '../../../../shared/contracts/chat';
import {
  characterMarketSourceSchema,
  DEFAULT_CHARACTER_MARKET_PREFERENCES,
  type CharacterMarketSource,
} from '../../../../shared/contracts/character-market';
import { permissionModeSchema, type PermissionMode } from '../../../../shared/contracts/workspaces';
import { shellLabel, shellPriority } from '../../../../shared/commands/shell-choice';
import { Button } from '../../components/ui/button';
import { Select } from '../../components/ui/select';
import { AppUpdatesSettingsSection } from './app-updates-settings-section';
import { ModelAssistanceSettingsSection } from './model-assistance-settings-section';

export function GeneralSettingsPage({
  services,
  active,
  modelSettings,
  modelServices,
  loadingModels,
  onOpenModelSettings,
  onDefaultPermissionChange,
}: {
  services: Pick<
    DesktopApi,
    | 'getCommandSettings'
    | 'saveCommandSettings'
    | 'saveDefaultPermission'
    | 'getCharacterMarketPreferences'
    | 'saveCharacterMarketPreferences'
    | 'getModelAssistanceSettings'
    | 'saveModelAssistanceSettings'
    | 'getAppUpdateState'
    | 'onAppUpdateStateChanged'
    | 'requestAppUpdate'
  >;
  active: boolean;
  modelSettings: ModelSettingsView;
  modelServices: ModelServiceVendor[];
  loadingModels: boolean;
  onOpenModelSettings: () => void;
  onDefaultPermissionChange?: (mode: PermissionMode) => void;
}) {
  const { t } = useTranslation('shell');
  const [settings, setSettings] = useState<CommandSettings | null>(null);
  const [marketSource, setMarketSource] = useState<CharacterMarketSource>(
    DEFAULT_CHARACTER_MARKET_PREFERENCES.source,
  );
  const [marketSourceReady, setMarketSourceReady] = useState(false);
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
  useEffect(() => {
    let current = true;
    void services
      .getCharacterMarketPreferences()
      .then((value) => {
        if (current) setMarketSource(value.source);
      })
      .catch(() => {
        if (current) setMessage(t('settings.marketSourceReadFailed'));
      })
      .finally(() => {
        if (current) setMarketSourceReady(true);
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
  async function saveMarketSource(source: CharacterMarketSource) {
    setPending(true);
    setMessage('');
    try {
      const saved = await services.saveCharacterMarketPreferences({ source });
      setMarketSource(saved.source);
      setMessage(t('settings.marketSourceSaved'));
    } catch {
      setMessage(t('command.settings.saveFailed'));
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
    <section className="settings-page general-settings-page">
      <div className="settings-page-content">
        <header className="settings-page-header">
          <h1>{t('settings.general')}</h1>
          <p className="mt-2 text-ui-sm leading-relaxed text-muted-foreground">
            {t('settings.generalDescription')}
          </p>
        </header>
        <h2 className="settings-preference-heading">
          <ScrapbookIcon name="terminal" fallback={SquareTerminal} aria-hidden="true" />
          {t('command.settings.section')}
        </h2>
        <div className="settings-preference-group settings-command-group">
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
                <ScrapbookIcon name="retry-reply" fallback={RefreshCw} className="size-icon-md" />
              </Button>
            </div>
          </div>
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
                {...(settings?.defaultPermissionMode === 'full'
                  ? { className: 'ui-select-full-access' }
                  : {})}
                onValueChange={(value) => void savePermission(permissionModeSchema.parse(value))}
                options={permissionModeSchema.options.map((mode) => ({
                  value: mode,
                  label: t(`chat.permission_${mode}`),
                  ...(mode === 'full' ? { className: 'ui-select-item-full-access' } : {}),
                }))}
              />
            </div>
          </div>
        </div>
        {settings?.installations.length === 0 && (
          <p className="command-setting-note">{t('command.settings.none')}</p>
        )}
        {settings?.restrictionReason && settings.selectedDialect !== 'bash' && (
          <p className="command-setting-note">{settings.restrictionReason}</p>
        )}
        {settings?.refreshFailed && (
          <p className="command-setting-note">{t('command.settings.refreshFailed')}</p>
        )}
        {active && (
          <ModelAssistanceSettingsSection
            services={services}
            profiles={modelSettings.profiles}
            vendors={modelServices}
            loadingModels={loadingModels}
            onOpenModelSettings={onOpenModelSettings}
          />
        )}
        <h2 className="settings-preference-heading">
          <ScrapbookIcon name="download-file" fallback={Download} aria-hidden="true" />
          {t('settings.marketSourceSection')}
        </h2>
        <div className="settings-preference-group settings-command-group">
          <div className="command-setting-row">
            <div>
              <h3 id="market-source-title">{t('settings.marketSource')}</h3>
              <p id="market-source-description">{t('settings.marketSourceDescription')}</p>
            </div>
            <div className="command-setting-control">
              <Select
                value={marketSource}
                disabled={pending || !marketSourceReady}
                aria-labelledby="market-source-title"
                aria-describedby="market-source-description"
                onValueChange={(value) =>
                  void saveMarketSource(characterMarketSourceSchema.parse(value))
                }
                options={characterMarketSourceSchema.options.map((source) => ({
                  value: source,
                  label: t(`settings.marketSource_${source}`),
                }))}
              />
            </div>
          </div>
        </div>
        <p role="status" className="command-setting-note">
          {message}
        </p>
        {active && <AppUpdatesSettingsSection services={services} />}
      </div>
    </section>
  );
}
