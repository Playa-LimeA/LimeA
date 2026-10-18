import { useEffect, useState } from 'react';
import { Blocks, Search } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type {
  SearchSettingsApi,
  SearchSettingsView,
  JsonValue,
} from '../../../../shared/contracts/web-search';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Select } from '../../components/ui/select';
import { Switch } from '../../components/ui/switch';

export function WebSearchSettingsPage({
  services,
  page,
}: {
  services: SearchSettingsApi;
  page: 'search' | 'plugins';
}) {
  const { t } = useTranslation('shell');
  const [settings, setSettings] = useState<SearchSettingsView | null>(null);
  const [editing, setEditing] = useState('limea.anysearch');
  const [endpoint, setEndpoint] = useState('');
  const [key, setKey] = useState('');
  const [options, setOptions] = useState('{}');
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
          setEditing(value.selectedProviderId ?? 'limea.anysearch');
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
  useEffect(() => {
    setEndpoint(provider?.config.endpoint ?? '');
    setOptions(JSON.stringify(provider?.config.options ?? {}, null, 2));
    setKey('');
  }, [provider]);
  async function update(action: () => Promise<SearchSettingsView | null>) {
    setPending(true);
    setMessage('');
    setFailed(false);
    try {
      const result = await action();
      if (result) {
        setSettings(result);
        setMessage(t('webSearch.saved'));
      }
    } catch {
      setFailed(true);
      setMessage(t('webSearch.saveFailed'));
    } finally {
      setPending(false);
    }
  }
  async function save(clearKey = false) {
    await update(async () => {
      const parsed: unknown = JSON.parse(options);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
        throw new Error('Invalid options');
      return services.saveSearchSource({
        providerId: editing,
        endpoint,
        options: parsed as Record<string, JsonValue>,
        ...(key && !clearKey ? { apiKey: key } : {}),
        ...(clearKey ? { clearKey: true } : {}),
      });
    });
  }
  async function test() {
    setPending(true);
    setMessage('');
    setFailed(false);
    try {
      const result = await services.testSearchProvider(editing);
      setMessage(t('webSearch.testPassed', { count: result.sourceCount }));
    } catch {
      setFailed(true);
      setMessage(t('webSearch.testFailed'));
    } finally {
      setPending(false);
    }
  }
  return (
    <section className="settings-page">
      <div className="settings-page-content">
        <header className="settings-page-header">
          <h1>{t(page === 'search' ? 'webSearch.title' : 'settings.plugins')}</h1>
        </header>
        {page === 'search' ? (
          <>
            <h2 className="settings-preference-heading">
              <Search aria-hidden="true" className="size-icon-md" />
              {t('webSearch.defaultSource')}
            </h2>
            <div className="settings-preference-group">
              <div className="command-setting-row">
                <div>
                  <h3 id="search-default-label">{t('webSearch.defaultSource')}</h3>
                  <p>{t('webSearch.routingDescription')}</p>
                </div>
                <Select
                  aria-labelledby="search-default-label"
                  disabled={pending || !settings}
                  value={settings?.selectedProviderId ?? 'off'}
                  onValueChange={(value) =>
                    void update(() => services.selectSearchProvider(value === 'off' ? null : value))
                  }
                  options={[
                    { value: 'off', label: t('webSearch.off') },
                    ...(settings?.providers.map((p) => ({
                      value: p.id,
                      label: p.name,
                      description: t(`webSearch.status.${p.status}`),
                    })) ?? []),
                  ]}
                />
              </div>
            </div>
            <h2 className="settings-preference-heading">
              <Blocks aria-hidden="true" className="size-icon-md" />
              {t('webSearch.sourceConfiguration')}
            </h2>
            <form
              className="settings-preference-group search-settings-form"
              onSubmit={(event) => {
                event.preventDefault();
                void save();
              }}
            >
              <fieldset disabled={pending || !settings}>
                <label htmlFor="search-edit-source">{t('webSearch.sourceConfiguration')}</label>
                <Select
                  id="search-edit-source"
                  value={editing}
                  onValueChange={setEditing}
                  options={settings?.providers.map((p) => ({ value: p.id, label: p.name })) ?? []}
                />
                {provider && (
                  <p className="search-setting-note">{t(`webSearch.status.${provider.status}`)}</p>
                )}
                <label htmlFor="search-endpoint">{t('webSearch.endpoint')}</label>
                <Input
                  id="search-endpoint"
                  type="url"
                  required
                  value={endpoint}
                  onChange={(event) => setEndpoint(event.target.value)}
                  autoComplete="off"
                />
                <label htmlFor="search-key">{t('webSearch.apiKey')}</label>
                <Input
                  id="search-key"
                  type="password"
                  value={key}
                  onChange={(event) => setKey(event.target.value)}
                  autoComplete="new-password"
                  placeholder={t(
                    provider?.config.credentialConfigured
                      ? 'webSearch.keySaved'
                      : 'webSearch.keyPlaceholder',
                  )}
                />
                <p className="search-setting-note">{t('webSearch.keyDescription')}</p>
                {editing === 'limea.anysearch' ? (
                  <>
                    <label htmlFor="search-zone">{t('webSearch.zone')}</label>
                    <Select
                      id="search-zone"
                      value={(() => {
                        try {
                          return String(
                            (JSON.parse(options) as Record<string, unknown>)['zone'] ?? 'auto',
                          );
                        } catch {
                          return 'auto';
                        }
                      })()}
                      onValueChange={(zone) =>
                        setOptions(JSON.stringify(zone === 'auto' ? {} : { zone }))
                      }
                      options={[
                        { value: 'auto', label: t('webSearch.automatic') },
                        { value: 'cn', label: t('webSearch.zoneCn') },
                        { value: 'intl', label: t('webSearch.zoneIntl') },
                      ]}
                    />
                  </>
                ) : (
                  <>
                    <label htmlFor="search-options">{t('webSearch.options')}</label>
                    <textarea
                      id="search-options"
                      value={options}
                      onChange={(event) => setOptions(event.target.value)}
                      spellCheck={false}
                      rows={5}
                    />
                    <p className="search-setting-note">{t('webSearch.optionsDescription')}</p>
                  </>
                )}
                <div className="search-settings-actions">
                  <Button type="submit">{t('webSearch.save')}</Button>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => void save(true)}
                    disabled={!provider?.config.credentialConfigured}
                  >
                    {t('webSearch.clearKey')}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => void test()}
                    disabled={
                      provider?.status !== 'ready' ||
                      Boolean(key) ||
                      endpoint !== provider?.config.endpoint ||
                      options !== JSON.stringify(provider?.config.options ?? {}, null, 2)
                    }
                  >
                    {t('webSearch.test')}
                  </Button>
                </div>
                <p className="search-setting-note">{t('webSearch.testDescription')}</p>
              </fieldset>
            </form>
          </>
        ) : (
          <>
            <div className="settings-model-heading-row">
              <p className="search-setting-note">{t('webSearch.pluginDescription')}</p>
              <Button
                disabled={pending || !settings}
                onClick={() => void update(() => services.importSearchPlugin())}
              >
                {t('webSearch.importPlugin')}
              </Button>
            </div>
            <p className="search-setting-note">{t('webSearch.pluginTrust')}</p>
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
                  </div>
                  <div className="search-settings-actions">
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
      </div>
    </section>
  );
}
