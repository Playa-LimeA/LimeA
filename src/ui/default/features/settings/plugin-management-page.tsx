import { ScrapbookIcon } from '../../components/scrapbook-icon';
import { useEffect, useRef, useState, type MouseEvent } from 'react';
import {
  Blocks,
  ChevronDown,
  Code2,
  FolderInput,
  FolderUp,
  Gamepad2,
  Info,
  LayoutGrid,
  Link2,
  List,
  MessagesSquare,
  MoreHorizontal,
  Palette,
  PenTool,
  Search,
  Settings2,
  Sparkles,
  Store,
  Trash2,
  TriangleAlert,
  Users,
  type LucideIcon,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { pluginCategories } from '../../../../shared/contracts/plugin-common';
import type {
  PluginSettingsView,
  PluginManagementApi,
  PluginViewMode,
  SetPluginTeamDirectEnabledInput,
} from '../../../../shared/contracts/plugin-management';
import { PluginSettingsDialog } from '../../../../plugins/renderer/settings-dialog';
import type { ConnectionApi } from '../../../../shared/contracts/connections';
import type { CharacterLibraryApi } from '../../../../shared/contracts/character-library';
import { PluginWindowButton } from './plugin-window-button';
import { PluginDetailPage } from './plugin-detail-page';
import { PluginTierBadge } from './plugin-tier-badge';
import { pluginPermissionLabel } from './plugin-permission-label';
import { InstalledPluginIcon } from './installed-plugin-icon';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '../../components/ui/popover';
import { Skeleton } from '../../components/ui/skeleton';
import { Switch } from '../../components/ui/switch';
import './character-market.css';
import './plugin-market.css';
import './plugin-management.css';

type InstalledPlugin = PluginSettingsView['plugins'][number];
type Filter = 'all' | 'active' | 'disabled' | 'attention';
type MarketGroupCategory = (typeof pluginCategories)[number];
type PluginActionProps = {
  services: PluginManagementApi;
  pending: boolean;
  onToggle: (pluginId: string, enabled: boolean) => void;
  onImport: (pluginId?: string) => void;
  onRemove: (pluginId: string) => void;
  onOpenPage: (pluginId: string, trigger: HTMLButtonElement) => void;
  onOpenSettings: (pluginId: string, trigger: HTMLButtonElement) => void;
};

const VIEW_LIST_THRESHOLD = 10;
const GROUP_ORDER = pluginCategories;
const GROUP_ICONS: Record<MarketGroupCategory, LucideIcon> = {
  games: Gamepad2,
  appearance: Palette,
  efficiency: Sparkles,
  social: Users,
  communication: MessagesSquare,
  code: Code2,
  design: PenTool,
  other: Blocks,
};

function marketCategoryOf(plugin: InstalledPlugin): MarketGroupCategory {
  const stored = plugin.category;
  if (stored === 'tools') return 'efficiency';
  if (stored) return stored;
  if (plugin.capabilities?.includes('miniGame')) return 'games';
  if (plugin.capabilities?.includes('background')) return 'appearance';
  if (plugin.capabilities?.includes('teamOffice')) return 'social';
  if (
    plugin.connectionAccess ||
    plugin.capabilities?.includes('tools') ||
    plugin.capabilities?.includes('search') ||
    plugin.capabilities?.includes('speech') ||
    plugin.capabilities?.includes('miniApp') ||
    plugin.capabilities?.includes('tab') ||
    plugin.capabilities?.includes('window') ||
    plugin.capabilities?.includes('settings')
  )
    return 'efficiency';
  return 'other';
}

function openFromContainer(
  event: MouseEvent<HTMLElement>,
  plugin: InstalledPlugin,
  onOpenPage: PluginActionProps['onOpenPage'],
) {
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
  if (trigger) onOpenPage(plugin.id, trigger);
}

function OpenPluginButton({
  plugin,
  onOpen,
}: {
  plugin: InstalledPlugin;
  onOpen: PluginActionProps['onOpenPage'];
}) {
  const { t } = useTranslation('shell');
  if (!plugin.page) return null;
  return (
    <Button variant="outline" size="sm" onClick={(event) => onOpen(plugin.id, event.currentTarget)}>
      {t('pluginDetail.open')}
    </Button>
  );
}

function PluginSettingsButton({
  plugin,
  pending,
  variant = 'ghost',
  onOpen,
}: {
  plugin: InstalledPlugin;
  pending: boolean;
  variant?: 'ghost' | 'outline';
  onOpen: PluginActionProps['onOpenSettings'];
}) {
  const { t } = useTranslation('shell');
  if (!plugin.capabilities?.includes('settings')) return null;
  return (
    <Button
      variant={variant}
      size="icon-sm"
      aria-label={t('pluginManager.openSettings')}
      title={t('pluginManager.openSettings')}
      disabled={pending || !plugin.settingsPanel || plugin.status !== 'active'}
      onClick={(event) => onOpen(plugin.id, event.currentTarget)}
    >
      <ScrapbookIcon name="preferences" fallback={Settings2} />
    </Button>
  );
}

function PluginActionsMenu({
  plugin,
  pending,
  onImport,
  onRemove,
}: Pick<PluginActionProps, 'pending' | 'onImport' | 'onRemove'> & {
  plugin: InstalledPlugin;
}) {
  const { t } = useTranslation('shell');
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t('pluginManager.moreActions', { name: plugin.name })}
          title={t('pluginManager.moreActions', { name: plugin.name })}
        >
          <MoreHorizontal aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="plugin-manager-menu">
        <Button
          variant="ghost"
          disabled={pending}
          onClick={() => {
            setOpen(false);
            onImport(plugin.id);
          }}
        >
          <FolderUp aria-hidden="true" />
          {t('webSearch.updatePlugin')}
        </Button>
        <Button
          variant="ghost"
          className="plugin-manager-remove"
          disabled={pending}
          aria-label={t('pluginManager.remove', { name: plugin.name })}
          onClick={() => {
            setOpen(false);
            onRemove(plugin.id);
          }}
        >
          <ScrapbookIcon name="delete-file" fallback={Trash2} />
          {t('webSearch.remove')}
        </Button>
      </PopoverContent>
    </Popover>
  );
}

function PluginCard({
  plugin,
  services,
  pending,
  onToggle,
  onImport,
  onRemove,
  onOpenPage,
  onOpenSettings,
}: { plugin: InstalledPlugin } & PluginActionProps) {
  const { t } = useTranslation('shell');
  return (
    <article
      className="plugin-market-card plugin-manager-card"
      aria-label={plugin.name}
      data-has-page={Boolean(plugin.page)}
      onClick={(event) => openFromContainer(event, plugin, onOpenPage)}
    >
      <div className="plugin-manager-card-heading">
        <InstalledPluginIcon url={plugin.iconUrl} />
        <div className="plugin-manager-identity">
          <h2>
            {plugin.page ? (
              <button
                id={`plugin-open-${plugin.id}`}
                className="plugin-manager-open-title"
                title={plugin.id}
                onClick={(event) => onOpenPage(plugin.id, event.currentTarget)}
              >
                {plugin.name}
              </button>
            ) : (
              plugin.name
            )}
            <PluginTierBadge tier={plugin.tier} />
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
              <span key={capability}>{t(`pluginManager.capabilities.${capability}`)}</span>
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
                plugin.connectionAccess.permissionLabel !== 'notion-read'
                  ? 'pluginDetail.writeConnectionRequired'
                  : 'pluginDetail.connectionRequired',
              )
            : plugin.permissions?.length
              ? t('pluginPanels.permissions', {
                  permissions: plugin.permissions
                    .map((permission) => pluginPermissionLabel(t, permission))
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
          <PluginWindowButton
            compact={!!plugin.page}
            plugin={plugin}
            pending={pending}
            services={services}
          />
          <OpenPluginButton plugin={plugin} onOpen={onOpenPage} />
          <PluginSettingsButton
            plugin={plugin}
            pending={pending}
            variant="outline"
            onOpen={onOpenSettings}
          />
          <PluginActionsMenu
            plugin={plugin}
            pending={pending}
            onImport={onImport}
            onRemove={onRemove}
          />
        </div>
      </footer>
    </article>
  );
}

function PluginRow({
  plugin,
  services,
  pending,
  onToggle,
  onImport,
  onRemove,
  onOpenPage,
  onOpenSettings,
}: { plugin: InstalledPlugin } & PluginActionProps) {
  const { t } = useTranslation('shell');
  const reason =
    plugin.status === 'failed'
      ? plugin.reason?.startsWith('plugin-database-')
        ? t('webSearch.databaseFailed', { code: plugin.reason })
        : t('webSearch.pluginStatus.failed')
      : undefined;
  return (
    <article
      className="plugin-manager-row"
      aria-label={plugin.name}
      data-has-page={Boolean(plugin.page)}
      data-status={plugin.status}
      onClick={(event) => openFromContainer(event, plugin, onOpenPage)}
    >
      <InstalledPluginIcon url={plugin.iconUrl} />
      <div className="plugin-manager-row-main">
        <div className="plugin-manager-row-title">
          <h3>
            {plugin.page ? (
              <button
                id={`plugin-open-${plugin.id}`}
                className="plugin-manager-open-title"
                title={plugin.id}
                onClick={(event) => onOpenPage(plugin.id, event.currentTarget)}
              >
                {plugin.name}
              </button>
            ) : (
              <span title={plugin.id}>{plugin.name}</span>
            )}
          </h3>
          <PluginTierBadge tier={plugin.tier} />
          {plugin.status !== 'active' && (
            <span
              className="plugin-manager-status"
              data-status={plugin.status}
              title={
                plugin.status === 'pending-restart' ? t('pluginManager.restartNotice') : undefined
              }
            >
              {t(`pluginManager.status.${plugin.status}`)}
            </span>
          )}
        </div>
        <div className="plugin-manager-row-meta">
          {plugin.connectionAccess && (
            <span
              className="plugin-manager-connection"
              title={t(
                plugin.connectionAccess.permissionLabel !== 'notion-read'
                  ? 'pluginDetail.writeConnectionRequired'
                  : 'pluginDetail.connectionRequired',
              )}
            >
              <Link2 aria-hidden="true" />
              {t('pluginManager.connection')}
            </span>
          )}
          {(plugin.capabilities ?? []).map((capability) => (
            <span key={capability}>{t(`pluginManager.capabilities.${capability}`)}</span>
          ))}
          <span className="plugin-manager-row-version">v{plugin.version}</span>
        </div>
        {reason && <p className="plugin-manager-row-reason">{reason}</p>}
      </div>
      <div className="plugin-manager-row-actions">
        <Switch
          aria-label={t('webSearch.enablePlugin', { name: plugin.name })}
          checked={plugin.enabled}
          disabled={pending}
          onCheckedChange={(enabled) => onToggle(plugin.id, enabled)}
        />
        <PluginWindowButton
          compact={!!plugin.page}
          plugin={plugin}
          pending={pending}
          services={services}
        />
        <OpenPluginButton plugin={plugin} onOpen={onOpenPage} />
        <PluginSettingsButton plugin={plugin} pending={pending} onOpen={onOpenSettings} />
        <PluginActionsMenu
          plugin={plugin}
          pending={pending}
          onImport={onImport}
          onRemove={onRemove}
        />
      </div>
    </article>
  );
}

function PluginGroupSection({
  category,
  plugins,
  collapsed,
  onToggleCollapsed,
  ...actions
}: {
  category: MarketGroupCategory;
  plugins: InstalledPlugin[];
  collapsed: boolean;
  onToggleCollapsed: () => void;
} & PluginActionProps) {
  const { t } = useTranslation('shell');
  const Icon = GROUP_ICONS[category];
  return (
    <section className="plugin-manager-group" aria-labelledby={`plugin-group-heading-${category}`}>
      <h2 id={`plugin-group-heading-${category}`} className="plugin-manager-group-heading">
        <button
          type="button"
          className="plugin-manager-group-toggle"
          aria-expanded={!collapsed}
          aria-controls={`plugin-group-${category}`}
          onClick={onToggleCollapsed}
        >
          <Icon aria-hidden="true" className="plugin-manager-group-icon" />
          <span>{t(`pluginMarket.${category}`)}</span>
          <span className="plugin-manager-group-count">{plugins.length}</span>
          <ChevronDown
            aria-hidden="true"
            className="plugin-manager-group-chevron"
            data-collapsed={collapsed}
          />
        </button>
      </h2>
      <div id={`plugin-group-${category}`} className="plugin-manager-list" hidden={collapsed}>
        {plugins.map((plugin) => (
          <PluginRow key={plugin.id} plugin={plugin} {...actions} />
        ))}
      </div>
    </section>
  );
}

export function PluginManagementPage({
  settings,
  pending,
  message,
  failed,
  onImport,
  onToggle,
  onToggleTeamDirect,
  onRefreshPluginSettings,
  onRemove,
  onRetry,
  onOpenMarket,
  services,
  active,
}: {
  settings: PluginSettingsView | null;
  services: PluginManagementApi & ConnectionApi & Pick<CharacterLibraryApi, 'characterLibrary'>;
  active: boolean;
  pending: boolean;
  message: string;
  failed: boolean;
  onImport: (pluginId?: string) => void;
  onToggle: (pluginId: string, enabled: boolean) => void;
  onToggleTeamDirect: (input: SetPluginTeamDirectEnabledInput) => void;
  onRefreshPluginSettings: () => void;
  onRemove: (pluginId: string) => void;
  onRetry: () => void;
  onOpenMarket?: (() => void) | undefined;
}) {
  const { t, i18n } = useTranslation('shell');
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [viewMode, setViewMode] = useState<PluginViewMode>('auto');
  const [collapsedGroups, setCollapsedGroups] = useState<Set<MarketGroupCategory>>(() => new Set());
  const [settingsId, setSettingsId] = useState<string | null>(null);
  const [pageId, setPageId] = useState<string | null>(null);
  const listScroll = useRef(0);
  const settingsTrigger = useRef<HTMLButtonElement | null>(null);
  const viewRequest = useRef(0);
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
  useEffect(() => {
    setCollapsedGroups(new Set());
  }, [filter, query]);
  useEffect(() => {
    if (settings?.viewMode) setViewMode(settings.viewMode);
  }, [settings?.viewMode]);
  function openPage(pluginId: string, trigger: HTMLButtonElement) {
    listScroll.current = trigger.closest('.settings-page')?.scrollTop ?? 0;
    setPageId(pluginId);
  }
  function openSettings(pluginId: string, trigger: HTMLButtonElement) {
    settingsTrigger.current = trigger;
    setSettingsId(pluginId);
  }
  function changeView(view: 'list' | 'grid') {
    const request = ++viewRequest.current;
    setViewMode(view);
    void services
      .setPluginViewMode({ viewMode: view })
      .then((next) => {
        if (request === viewRequest.current && next.viewMode) setViewMode(next.viewMode);
      })
      .catch(() => {
        if (request !== viewRequest.current) return;
        // 保存失败时重新读取数据库，避免连续切换后的乐观值回退到错误状态。
        void services
          .getPluginSettings()
          .then((persisted) => {
            if (request === viewRequest.current)
              setViewMode(persisted.viewMode ?? settings?.viewMode ?? 'auto');
          })
          .catch(() => {
            if (request === viewRequest.current) setViewMode(settings?.viewMode ?? 'auto');
          });
      });
  }
  function toggleGroup(category: MarketGroupCategory) {
    setCollapsedGroups((current) => {
      const next = new Set(current);
      if (next.has(category)) next.delete(category);
      else next.add(category);
      return next;
    });
  }
  const matchesFilter = (plugin: InstalledPlugin, value: Filter) =>
    value === 'all' ||
    (value === 'attention'
      ? plugin.status === 'failed' || plugin.status === 'pending-restart'
      : plugin.status === value);
  const matchesSearch = (plugin: InstalledPlugin, value: string) =>
    [
      plugin.name,
      plugin.id,
      plugin.page?.description ?? '',
      plugin.page?.author ?? '',
      ...(plugin.capabilities ?? []).map((capability) =>
        t(`pluginManager.capabilities.${capability}`),
      ),
      ...(plugin.tools ?? []).map((tool) => tool.title),
      ...(plugin.skills ?? []).map((skill) => skill.title),
      t(`pluginMarket.${marketCategoryOf(plugin)}`),
    ]
      .join(' ')
      .toLocaleLowerCase()
      .includes(value);
  const visible = plugins.filter(
    (plugin) =>
      matchesFilter(plugin, filter) && matchesSearch(plugin, query.trim().toLocaleLowerCase()),
  );
  const collator = new Intl.Collator(i18n.language, { sensitivity: 'base' });
  const groups = GROUP_ORDER.map((category) => ({
    category,
    plugins: visible
      .filter((plugin) => marketCategoryOf(plugin) === category)
      .sort((a, b) => collator.compare(a.name, b.name)),
  })).filter((group) => group.plugins.length > 0);
  const attentionCount = plugins.filter(
    (plugin) => plugin.status === 'failed' || plugin.status === 'pending-restart',
  ).length;
  const view =
    viewMode === 'auto' ? (plugins.length >= VIEW_LIST_THRESHOLD ? 'list' : 'grid') : viewMode;
  const actionProps: PluginActionProps = {
    services,
    pending,
    onToggle,
    onImport,
    onRemove,
    onOpenPage: openPage,
    onOpenSettings: openSettings,
  };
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
        onToggleTeamDirect={onToggleTeamDirect}
        onRefreshPluginSettings={onRefreshPluginSettings}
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
                <ScrapbookIcon name="plugin-market" fallback={Store} />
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
            <ScrapbookIcon name="plugins" fallback={Blocks} />
            <h2>{t('pluginManager.empty')}</h2>
            <p>{t('pluginManager.emptyHint')}</p>
            {onOpenMarket && (
              <Button onClick={onOpenMarket}>
                <ScrapbookIcon name="plugin-market" fallback={Store} />
                {t('pluginManager.browseMarket')}
              </Button>
            )}
          </div>
        ) : settings ? (
          <>
            <div className="plugin-manager-toolbar">
              <div className="plugin-market-search">
                <ScrapbookIcon name="search-content" fallback={Search} />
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
              <div
                className="plugin-manager-view-switch"
                role="group"
                aria-label={t('pluginManager.viewMode')}
              >
                <Button
                  variant={view === 'list' ? 'secondary' : 'ghost'}
                  size="icon-sm"
                  aria-label={t('pluginManager.view.list')}
                  aria-pressed={view === 'list'}
                  onClick={() => changeView('list')}
                >
                  <List aria-hidden="true" />
                </Button>
                <Button
                  variant={view === 'grid' ? 'secondary' : 'ghost'}
                  size="icon-sm"
                  aria-label={t('pluginManager.view.grid')}
                  aria-pressed={view === 'grid'}
                  onClick={() => changeView('grid')}
                >
                  <LayoutGrid aria-hidden="true" />
                </Button>
              </div>
            </div>
            {attentionCount > 0 && filter !== 'attention' && (
              <div className="plugin-manager-attention">
                <TriangleAlert aria-hidden="true" />
                <p role="status">{t('pluginManager.attention', { count: attentionCount })}</p>
                <Button
                  variant="link"
                  size="sm"
                  className="plugin-manager-attention-action"
                  onClick={() => setFilter('attention')}
                >
                  {t('pluginManager.review')}
                </Button>
              </div>
            )}
            {visible.length === 0 ? (
              <div className="plugin-manager-empty">
                <ScrapbookIcon name="search-content" fallback={Search} />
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
            ) : view === 'list' ? (
              <div className="plugin-manager-groups">
                {groups.map((group) => (
                  <PluginGroupSection
                    key={group.category}
                    category={group.category}
                    plugins={group.plugins}
                    collapsed={collapsedGroups.has(group.category)}
                    onToggleCollapsed={() => toggleGroup(group.category)}
                    {...actionProps}
                  />
                ))}
              </div>
            ) : (
              <div className="plugin-manager-grid">
                {visible.map((plugin) => (
                  <PluginCard key={plugin.id} plugin={plugin} {...actionProps} />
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
