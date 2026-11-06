import type {
  PluginManagementApi,
  PluginSettingsView,
} from '../../../../shared/contracts/plugin-management';
import { useEffect, useRef, useState } from 'react';
import type { ConnectionApi } from '../../../../shared/contracts/connections';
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
import { PluginManagementPage } from './plugin-management-page';
import { notifyBackgroundChanged } from '../../../../plugins/renderer/background-layer';

export function ServiceSettingsPage({
  services,
  page,
  onOpenPluginMarket,
  active = true,
}: {
  services: SearchSettingsApi & PluginManagementApi & ConnectionApi;
  page: 'services' | 'plugins';
  onOpenPluginMarket?: () => void;
  active?: boolean;
}) {
  const { t } = useTranslation('shell');
  const [settings, setSettings] = useState<SearchSettingsView | null>(null);
  const [plugins, setPlugins] = useState<PluginSettingsView | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [selectedSource, setSelectedSource] = useState('limea.anysearch');
  const sourceTrigger = useRef<HTMLButtonElement | null>(null);
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  const [loadRevision, setLoadRevision] = useState(0);
  const [message, setMessage] = useState('');
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let current = true;
    setFailed(false);
    setMessage('');
    void (page === 'plugins' ? services.getPluginSettings() : services.getSearchSettings())
      .then((value) => {
        if (current) {
          if ('providers' in value) {
            setSettings(value);
            setSelectedSource(value.selectedProviderId ?? 'limea.anysearch');
          } else setPlugins(value);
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
  }, [services, t, loadRevision, page]);
  const provider = settings?.providers.find((p) => p.id === editing);
  const selectedProvider = settings?.providers.find((p) => p.id === selectedSource);
  async function update(action: () => Promise<SearchSettingsView | PluginSettingsView | null>) {
    if (pendingRef.current) return;
    pendingRef.current = true;
    setPending(true);
    setMessage('');
    setFailed(false);
    try {
      const result = await action();
      if (result) {
        if ('providers' in result) {
          setSettings(result);
          if (result.selectedProviderId) setSelectedSource(result.selectedProviderId);
        } else {
          setPlugins(result);
          // 切回服务页时由上方加载流程刷新来源可用性。
        }
        setMessage(t(page === 'plugins' ? 'pluginManager.saved' : 'webSearch.saved'));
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
      pendingRef.current = false;
      setPending(false);
    }
  }
  // 插件命令不返回设置视图，单独跑：成功失败都只更新提示文案。
  async function runCommand(pluginId: string, method: string) {
    if (pendingRef.current) return;
    pendingRef.current = true;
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
      pendingRef.current = false;
      setPending(false);
    }
  }
  if (page === 'plugins')
    return (
      <PluginManagementPage
        active={active}
        services={services}
        settings={plugins}
        pending={pending}
        message={message}
        failed={failed}
        onOpenMarket={onOpenPluginMarket}
        onImport={(id) => void update(() => services.importPlugin(id))}
        onToggle={(pluginId, enabled) =>
          void update(() => services.setPluginEnabled({ pluginId, enabled }))
        }
        onRemove={(id) => void update(() => services.removePlugin(id))}
        onCommand={(pluginId, method) => void runCommand(pluginId, method)}
        onRetry={() => setLoadRevision((revision) => revision + 1)}
      />
    );
  return (
    <section className="settings-page">
      <div className="settings-page-content">
        <header className="settings-page-header">
          <h1>{t('settings.serviceConfiguration')}</h1>
        </header>
        <div className="settings-service-heading">
          <h2 className="settings-preference-heading">
            <Search aria-hidden="true" />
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
                void update(() => services.selectSearchProvider(enabled ? selectedSource : null))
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
              <h3>{t('webSearch.providerKey', { name: selectedProvider?.name ?? 'AnySearch' })}</h3>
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
