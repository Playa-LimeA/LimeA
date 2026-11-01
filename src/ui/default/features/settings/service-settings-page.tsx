import { useEffect, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type {
  SearchSettingsApi,
  SearchSettingsView,
} from '../../../../shared/contracts/web-search';
import { Button } from '../../components/ui/button';
import { Select } from '../../components/ui/select';
import { Switch } from '../../components/ui/switch';
import { SearchSourceDialog } from './search-source-dialog';
import { notifyBackgroundChanged } from '../../../../plugins/renderer/background-layer';

export function ServiceSettingsPage({
  services,
  page,
}: {
  services: SearchSettingsApi;
  page: 'services' | 'plugins';
}) {
  const { t } = useTranslation('shell');
  const [settings, setSettings] = useState<SearchSettingsView | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [selectedSource, setSelectedSource] = useState('limea.anysearch');
  const sourceTrigger = useRef<HTMLButtonElement | null>(null);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState('');
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let current = true;
    void services
      .getSearchSettings()
      .then((value) => {
        if (current) {
          setSettings(value);
          setSelectedSource(value.selectedProviderId ?? 'limea.anysearch');
        }
      })
      .catch(() => {
        if (current) {
          setFailed(true);
          setMessage(t('webSearch.loadFailed'));
        }
      });
    return () => {
      current = false;
    };
  }, [services, t]);
  const provider = settings?.providers.find((p) => p.id === editing);
  const selectedProvider = settings?.providers.find((p) => p.id === selectedSource);
  async function update(action: () => Promise<SearchSettingsView | null>) {
    setPending(true);
    setMessage('');
    setFailed(false);
    try {
      const result = await action();
      if (result) {
        setSettings(result);
        if (result.selectedProviderId) setSelectedSource(result.selectedProviderId);
        setMessage(t('webSearch.saved'));
      }
      // 插件启停/移除/导入都会改变背景插件集合，让背景层重新对齐。
      notifyBackgroundChanged();
    } catch (error) {
      setFailed(true);
      const message = error instanceof Error ? error.message : '';
      const key = message.includes('search-plugin-duplicate-id')
        ? 'duplicatePlugin'
        : message.includes('search-plugin-update-target')
          ? 'updateTargetMismatch'
          : message.includes('search-plugin-update-version')
            ? 'updateVersionInvalid'
            : 'saveFailed';
      setMessage(t(`webSearch.${key}`));
    } finally {
      setPending(false);
    }
  }
  // 插件命令不返回设置视图，单独跑：成功失败都只更新提示文案。
  async function runCommand(pluginId: string, method: string) {
    setPending(true);
    setMessage('');
    setFailed(false);
    try {
      await services.pluginCommand({ pluginId, method });
      setMessage(t('webSearch.wallpaperUpdated'));
    } catch {
      setFailed(true);
      setMessage(t('webSearch.commandFailed'));
    } finally {
      setPending(false);
    }
  }
  return (
    <section className="settings-page">
      <div className="settings-page-content">
        <header className="settings-page-header">
          <h1>{t(page === 'services' ? 'settings.serviceConfiguration' : 'settings.plugins')}</h1>
        </header>
        {page === 'services' ? (
          <>
            <div className="settings-service-heading">
              <h2 className="settings-preference-heading">
                <Search aria-hidden="true" className="size-icon-md" />
                {t('webSearch.title')}
              </h2>
              <p className="command-setting-note">{t('webSearch.routingDescription')}</p>
            </div>
            <div className="settings-preference-group settings-service-group">
              <div className="command-setting-row">
                <div>
                  <h3 id="search-enabled-label">{t('webSearch.enableExternal')}</h3>
                </div>
                <Switch
                  aria-labelledby="search-enabled-label"
                  checked={Boolean(settings?.selectedProviderId)}
                  disabled={pending || !settings}
                  onCheckedChange={(enabled) =>
                    void update(() =>
                      services.selectSearchProvider(enabled ? selectedSource : null),
                    )
                  }
                />
              </div>
              <div className="command-setting-row">
                <div>
                  <h3 id="search-default-label">{t('webSearch.sources')}</h3>
                </div>
                <Select
                  aria-labelledby="search-default-label"
                  className="search-default-source"
                  disabled={pending || !settings}
                  value={selectedSource}
                  onValueChange={(value) => {
                    if (settings?.selectedProviderId)
                      void update(() => services.selectSearchProvider(value));
                    else setSelectedSource(value);
                  }}
                  options={
                    settings?.providers.map((p) => ({
                      value: p.id,
                      label: p.name,
                      description: t(`webSearch.status.${p.status}`),
                    })) ?? []
                  }
                />
              </div>
              <div className="command-setting-row">
                <div>
                  <h3>
                    {t('webSearch.providerKey', { name: selectedProvider?.name ?? 'AnySearch' })}
                  </h3>
                  {selectedProvider && <p>{t(`webSearch.status.${selectedProvider.status}`)}</p>}
                </div>
                <Button
                  ref={sourceTrigger}
                  type="button"
                  variant="outline"
                  aria-label={t('webSearch.configureProvider', {
                    name: selectedProvider?.name ?? 'AnySearch',
                  })}
                  disabled={pending || !selectedProvider}
                  onClick={() => {
                    setMessage('');
                    setEditing(selectedSource);
                  }}
                >
                  {t('webSearch.configure')}
                </Button>
              </div>
            </div>
          </>
        ) : (
          <>
            <div className="settings-plugin-toolbar">
              <Button
                disabled={pending || !settings}
                onClick={() => void update(() => services.importSearchPlugin())}
              >
                {t('webSearch.importPlugin')}
              </Button>
            </div>
            <p className="search-setting-note">{t('pluginPanels.trust')}</p>
            <div className="settings-preference-group">
              {!settings?.plugins.length && (
                <p className="search-plugin-empty">{t('webSearch.noPlugins')}</p>
              )}
              {settings?.plugins.map((plugin) => (
                <div className="command-setting-row" key={plugin.id}>
                  <div>
                    <h3>
                      {plugin.name} <span className="search-setting-note">{plugin.version}</span>
                    </h3>
                    <p>{t(`webSearch.pluginStatus.${plugin.status}`)}</p>
                    {plugin.reason?.startsWith('plugin-database-') && (
                      <p className="search-setting-note">
                        {t('webSearch.databaseFailed', { code: plugin.reason })}
                      </p>
                    )}
                    {!!plugin.permissions?.length && (
                      <p className="search-setting-note">
                        {t('pluginPanels.permissions', {
                          permissions: plugin.permissions.join('、'),
                        })}
                      </p>
                    )}
                  </div>
                  <div className="search-settings-actions">
                    <Button
                      variant="ghost"
                      disabled={pending}
                      onClick={() => void update(() => services.importSearchPlugin(plugin.id))}
                    >
                      {t('webSearch.updatePlugin')}
                    </Button>
                    {plugin.backgroundUrl && (
                      <>
                        <Button
                          variant="ghost"
                          disabled={pending}
                          onClick={() => void runCommand(plugin.id, 'pick')}
                        >
                          {t('webSearch.pickWallpaper')}
                        </Button>
                        <Button
                          variant="ghost"
                          disabled={pending}
                          onClick={() => void runCommand(plugin.id, 'clear')}
                        >
                          {t('webSearch.clearWallpaper')}
                        </Button>
                      </>
                    )}
                    <Switch
                      aria-label={t('webSearch.enablePlugin', { name: plugin.name })}
                      checked={plugin.enabled}
                      disabled={pending}
                      onCheckedChange={(enabled) =>
                        void update(() =>
                          services.setSearchPluginEnabled({ pluginId: plugin.id, enabled }),
                        )
                      }
                    />
                    <Button
                      variant="ghost"
                      disabled={pending}
                      onClick={() => void update(() => services.removeSearchPlugin(plugin.id))}
                    >
                      {t('webSearch.remove')}
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          </>
        )}
        {!settings && !failed && (
          <p className="search-setting-note" role="status">
            {t('webSearch.loading')}
          </p>
        )}
        {message && (
          <p
            className="search-settings-feedback"
            role={failed ? 'alert' : 'status'}
            data-error={failed}
          >
            {message}
          </p>
        )}
        {page === 'services' && provider && (
          <SearchSourceDialog
            key={provider.id}
            provider={provider}
            services={services}
            onSaved={(value) => {
              setSettings(value);
              setFailed(false);
              setMessage(t('webSearch.saved'));
            }}
            onClose={() => setEditing(null)}
            onReturnFocus={() => sourceTrigger.current?.focus()}
          />
        )}
      </div>
    </section>
  );
}
