import { useEffect, useRef, useState } from 'react';
import {
  Blocks,
  FolderInput,
  FolderUp,
  Image,
  ImageOff,
  Info,
  Search,
  Settings2,
  Store,
  Trash2,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type {
  PluginSettingsView,
  PluginManagementApi,
} from '../../../../shared/contracts/plugin-management';
import { PluginSettingsDialog } from '../../../../plugins/renderer/settings-dialog';
import type { ConnectionApi } from '../../../../shared/contracts/connections';
import { PluginDetailPage } from './plugin-detail-page';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Skeleton } from '../../components/ui/skeleton';
import { Switch } from '../../components/ui/switch';
import './character-market.css';
import './plugin-market.css';
import './plugin-management.css';

type InstalledPlugin = PluginSettingsView['plugins'][number];
type Filter = 'all' | 'active' | 'disabled' | 'attention';

function InstalledPluginIcon({ plugin }: { plugin: InstalledPlugin }) {
  const [failedUrl, setFailedUrl] = useState<string>();
  return (
    <span className="plugin-market-icon">
      {plugin.iconUrl && plugin.iconUrl !== failedUrl ? (
        <img
          src={plugin.iconUrl}
          alt=""
          loading="lazy"
          decoding="async"
          onError={() => setFailedUrl(plugin.iconUrl)}
        />
      ) : (
        <Blocks aria-hidden="true" />
      )}
    </span>
  );
}

export function PluginManagementPage({
  settings,
  pending,
  message,
  failed,
  onImport,
  onToggle,
  onRemove,
  onCommand,
  onRetry,
  onOpenMarket,
  services,
  active,
}: {
  settings: PluginSettingsView | null;
  services: PluginManagementApi & ConnectionApi;
  active: boolean;
  pending: boolean;
  message: string;
  failed: boolean;
  onImport: (pluginId?: string) => void;
  onToggle: (pluginId: string, enabled: boolean) => void;
  onRemove: (pluginId: string) => void;
  onCommand: (pluginId: string, method: string) => void;
  onRetry: () => void;
  onOpenMarket?: (() => void) | undefined;
}) {
  const { t } = useTranslation('shell');
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [settingsId, setSettingsId] = useState<string | null>(null);
  const [pageId, setPageId] = useState<string | null>(null);
  const listScroll = useRef(0);
  const settingsTrigger = useRef<HTMLButtonElement | null>(null);
  const plugins = settings?.plugins ?? [];
  const settingsPlugin = active
    ? plugins.find(
        (plugin) => plugin.id === settingsId && plugin.settingsPanel && plugin.status === 'active',
      )
    : undefined;
  useEffect(() => {
    if (settingsId && !settingsPlugin) setSettingsId(null);
  }, [settingsId, settingsPlugin]);
  const pagePlugin = active
    ? plugins.find((plugin) => plugin.id === pageId && plugin.page)
    : undefined;
  useEffect(() => {
    if (pageId && !pagePlugin) setPageId(null);
  }, [pageId, pagePlugin]);
  function openPage(pluginId: string, trigger: HTMLButtonElement) {
    listScroll.current = trigger.closest('.settings-page')?.scrollTop ?? 0;
    setPageId(pluginId);
  }
  const matchesFilter = (plugin: InstalledPlugin, value: Filter) =>
    value === 'all' ||
    (value === 'attention'
      ? plugin.status === 'failed' || plugin.status === 'pending-restart'
      : plugin.status === value);
  const visible = plugins.filter(
    (plugin) =>
      matchesFilter(plugin, filter) &&
      [
        plugin.name,
        plugin.id,
        ...(plugin.capabilities ?? []).map((capability) =>
          t(`pluginManager.capabilities.${capability}`),
        ),
      ]
        .join(' ')
        .toLocaleLowerCase()
        .includes(query.trim().toLocaleLowerCase()),
  );
  if (pagePlugin)
    return (
      <PluginDetailPage
        key={`${pagePlugin.id}:${pagePlugin.connectionAccess?.installationId}:${pagePlugin.page!.resourceBase}:${pagePlugin.status}`}
        plugin={pagePlugin}
        services={services}
        pending={pending}
        message={message}
        failed={failed}
        onToggle={onToggle}
        onImport={onImport}
        onRemove={onRemove}
        onBack={() => {
          const id = pagePlugin.id;
          setPageId(null);
          requestAnimationFrame(() => {
            const trigger = document.getElementById(`plugin-open-${id}`);
            trigger?.focus({ preventScroll: true });
            const list = trigger?.closest('.settings-page');
            if (list) list.scrollTop = listScroll.current;
          });
        }}
      />
    );
  return (
    <section
      className="settings-page plugin-market-page plugin-management-page"
      aria-labelledby="plugin-management-heading"
    >
      <div className="settings-page-content">
        <header className="settings-page-header character-market-header">
          <div>
            <h1 id="plugin-management-heading">{t('settings.plugins')}</h1>
            <p>{t('pluginManager.description')}</p>
          </div>
          <div className="plugin-market-actions">
            {onOpenMarket && (
              <Button variant="outline" size="sm" onClick={onOpenMarket}>
                <Store aria-hidden="true" />
                {t('chat.pluginMarket')}
              </Button>
            )}
            <Button size="sm" disabled={pending || !settings} onClick={() => onImport()}>
              <FolderInput aria-hidden="true" />
              {t('webSearch.importPlugin')}
            </Button>
          </div>
        </header>
        {message && (
          <div
            className="plugin-manager-feedback"
            role={failed ? 'alert' : 'status'}
            data-error={failed}
          >
            <p>{message}</p>
            {failed && !settings && (
              <Button variant="outline" size="sm" onClick={onRetry}>
                {t('pluginManager.retry')}
              </Button>
            )}
          </div>
        )}
        {!settings && !failed ? (
          <div
            className="plugin-manager-grid"
            role="status"
            aria-busy="true"
            aria-label={t('webSearch.loading')}
          >
            {[0, 1].map((key) => (
              <div className="plugin-manager-loading" key={key} aria-hidden="true">
                <Skeleton className="plugin-manager-loading-icon" />
                <Skeleton className="plugin-manager-loading-line" />
                <Skeleton className="plugin-manager-loading-body" />
              </div>
            ))}
          </div>
        ) : settings && plugins.length === 0 ? (
          <div className="plugin-manager-empty">
            <Blocks aria-hidden="true" />
            <h2>{t('pluginManager.empty')}</h2>
            <p>{t('pluginManager.emptyHint')}</p>
            {onOpenMarket && (
              <Button onClick={onOpenMarket}>
                <Store aria-hidden="true" />
                {t('pluginManager.browseMarket')}
              </Button>
            )}
          </div>
        ) : settings ? (
          <>
            <div className="plugin-market-search">
              <Search aria-hidden="true" />
              <Input
                type="search"
                aria-label={t('pluginManager.search')}
                placeholder={t('pluginManager.search')}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </div>
            <div
              className="plugin-market-filters"
              role="group"
              aria-label={t('pluginManager.filters')}
            >
              {(['all', 'active', 'disabled', 'attention'] as const).map((value) => (
                <Button
                  key={value}
                  size="sm"
                  variant={filter === value ? 'secondary' : 'ghost'}
                  aria-pressed={filter === value}
                  onClick={() => setFilter(value)}
                >
                  {t(`pluginManager.filter.${value}`)}
                  <span className="plugin-manager-count" aria-hidden="true">
                    {plugins.filter((plugin) => matchesFilter(plugin, value)).length}
                  </span>
                </Button>
              ))}
            </div>
            {visible.length === 0 ? (
              <div className="plugin-manager-empty">
                <Search aria-hidden="true" />
                <h2>{t('pluginManager.noMatches')}</h2>
                <p>{t('pluginMarket.searchHint')}</p>
                <Button
                  variant="outline"
                  onClick={() => {
                    setQuery('');
                    setFilter('all');
                  }}
                >
                  {t('pluginManager.clearFilters')}
                </Button>
              </div>
            ) : (
              <div className="plugin-manager-grid">
                {visible.map((plugin) => (
                  <article
                    className="plugin-market-card plugin-manager-card"
                    key={plugin.id}
                    aria-label={plugin.name}
                    data-has-page={Boolean(plugin.page)}
                    onClick={(event) => {
                      if (
                        !plugin.page ||
                        !(event.target instanceof Element) ||
                        event.target.closest('button, a, input, label, [role="switch"]') ||
                        window.getSelection()?.toString()
                      )
                        return;
                      const trigger = event.currentTarget.querySelector<HTMLButtonElement>(
                        '.plugin-manager-open-title',
                      );
                      if (trigger) openPage(plugin.id, trigger);
                    }}
                  >
                    <div className="plugin-manager-card-heading">
                      <InstalledPluginIcon plugin={plugin} />
                      <div className="plugin-manager-identity">
                        <h2>
                          {plugin.page ? (
                            <button
                              id={`plugin-open-${plugin.id}`}
                              className="plugin-manager-open-title"
                              onClick={(event) => openPage(plugin.id, event.currentTarget)}
                            >
                              {plugin.name}
                            </button>
                          ) : (
                            plugin.name
                          )}
                        </h2>
                        <p title={plugin.id}>{plugin.id}</p>
                      </div>
                      <span className="plugin-manager-version" title={`v${plugin.version}`}>
                        v{plugin.version}
                      </span>
                    </div>
                    <div className="plugin-manager-card-body">
                      <span
                        className="plugin-manager-status"
                        data-status={plugin.status}
                        title={t(`webSearch.pluginStatus.${plugin.status}`)}
                      >
                        {t(`pluginManager.status.${plugin.status}`)}
                      </span>
                      {!!plugin.capabilities?.length && (
                        <div className="plugin-manager-capabilities">
                          {plugin.capabilities.map((capability) => (
                            <span key={capability}>
                              {t(`pluginManager.capabilities.${capability}`)}
                            </span>
                          ))}
                        </div>
                      )}
                      {plugin.status === 'pending-restart' && (
                        <p className="plugin-manager-notice">{t('pluginManager.restartNotice')}</p>
                      )}
                      {plugin.status === 'failed' && (
                        <p className="plugin-manager-notice" data-error="true">
                          {plugin.reason?.startsWith('plugin-database-')
                            ? t('webSearch.databaseFailed', { code: plugin.reason })
                            : t('webSearch.pluginStatus.failed')}
                        </p>
                      )}
                      <p className="plugin-manager-permissions">
                        {plugin.connectionAccess
                          ? t(
                              plugin.connectionAccess.permissionLabel === 'notion-read-write'
                                ? 'pluginDetail.writeConnectionRequired'
                                : 'pluginDetail.connectionRequired',
                            )
                          : plugin.permissions?.length
                            ? t('pluginPanels.permissions', {
                                permissions: plugin.permissions
                                  .map((permission) =>
                                    permission === 'fs:plugin-data'
                                      ? t('pluginManager.localData')
                                      : permission,
                                  )
                                  .join(', '),
                              })
                            : t('pluginManager.noPermissions')}
                      </p>
                    </div>
                    <footer className="plugin-manager-card-actions">
                      <label className="plugin-manager-toggle">
                        <Switch
                          aria-label={t('webSearch.enablePlugin', { name: plugin.name })}
                          checked={plugin.enabled}
                          disabled={pending}
                          onCheckedChange={(enabled) => onToggle(plugin.id, enabled)}
                        />
                        <span>{t('pluginManager.toggle')}</span>
                      </label>
                      <div className="plugin-manager-actions">
                        {plugin.page && (
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={(event) => openPage(plugin.id, event.currentTarget)}
                          >
                            {t('pluginDetail.open')}
                          </Button>
                        )}
                        {plugin.capabilities?.includes('settings') && (
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={
                              pending || !plugin.settingsPanel || plugin.status !== 'active'
                            }
                            onClick={(event) => {
                              settingsTrigger.current = event.currentTarget;
                              setSettingsId(plugin.id);
                            }}
                          >
                            <Settings2 aria-hidden="true" />
                            {t('pluginManager.openSettings')}
                          </Button>
                        )}
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={pending}
                          onClick={() => onImport(plugin.id)}
                        >
                          <FolderUp aria-hidden="true" />
                          {t('webSearch.updatePlugin')}
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          className="plugin-manager-remove"
                          disabled={pending}
                          aria-label={t('pluginManager.remove', { name: plugin.name })}
                          onClick={() => onRemove(plugin.id)}
                        >
                          <Trash2 aria-hidden="true" />
                          {t('webSearch.remove')}
                        </Button>
                      </div>
                      {plugin.backgroundUrl && (
                        <div className="plugin-manager-wallpaper">
                          <Button
                            variant="ghost"
                            size="sm"
                            disabled={pending}
                            onClick={() => onCommand(plugin.id, 'pick')}
                          >
                            <Image aria-hidden="true" />
                            {t('webSearch.pickWallpaper')}
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            disabled={pending}
                            onClick={() => onCommand(plugin.id, 'clear')}
                          >
                            <ImageOff aria-hidden="true" />
                            {t('webSearch.clearWallpaper')}
                          </Button>
                        </div>
                      )}
                    </footer>
                  </article>
                ))}
              </div>
            )}
          </>
        ) : null}
        {settings && (
          <p className="plugin-manager-trust">
            <Info aria-hidden="true" />
            <span>{t('pluginPanels.trust')}</span>
          </p>
        )}
        {settingsPlugin && (
          <PluginSettingsDialog
            plugin={settingsPlugin}
            services={services}
            onClose={() => setSettingsId(null)}
            onRestoreFocus={() => settingsTrigger.current?.focus()}
          />
        )}
      </div>
    </section>
  );
}
