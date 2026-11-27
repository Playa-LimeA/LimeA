import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, Blocks, Download, RefreshCw, Search, Settings2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { CharacterLibraryApi } from '../../../../shared/contracts/character-library';
import type { CharacterMarketSource } from '../../../../shared/contracts/character-market';
import {
  PLUGIN_MARKET_GITCODE_REPOSITORY,
  PLUGIN_MARKET_REPOSITORY,
  pluginMarketCategories,
  type PluginMarketApi,
  type PluginMarketItem,
} from '../../../../shared/contracts/plugin-market';
import { notifyPluginsChanged } from '../../../../plugins/renderer/plugin-events';
import { PluginTierBadge } from './plugin-tier-badge';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Skeleton } from '../../components/ui/skeleton';
import { GitHubIcon } from '../../components/github-icon';
import gitcodeLogo from '../../assets/gitcode.png?url';
import './character-market.css';
import './plugin-market.css';

function PluginIcon({ item, services }: { item: PluginMarketItem; services: PluginMarketApi }) {
  const [src, setSrc] = useState<string | null>(null);
  const target = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    let active = true;
    const element = target.current;
    if (!element || !item.icon) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        observer.disconnect();
        void services
          .getPluginMarketIcon({ id: item.id, sha256: item.sha256 })
          .then((value) => {
            if (active) setSrc(value);
          })
          .catch(() => {});
      },
      { rootMargin: '160px' },
    );
    observer.observe(element);
    return () => {
      active = false;
      observer.disconnect();
    };
  }, [services, item.id, item.sha256, item.icon]);
  return (
    <span className="plugin-market-icon" ref={target}>
      {src ? <img src={src} alt="" /> : <Blocks aria-hidden="true" />}
    </span>
  );
}

export function PluginMarketPage({
  services,
  onManage,
}: {
  services: PluginMarketApi & Pick<CharacterLibraryApi, 'getCharacterMarketPreferences'>;
  onManage: () => void;
}) {
  const { t } = useTranslation('shell');
  const [source, setSource] = useState<CharacterMarketSource>('github');
  const [items, setItems] = useState<PluginMarketItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    void services
      .getCharacterMarketPreferences()
      .then((value) => {
        if (active) setSource(value.source);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [services]);
  const busyRef = useRef(false);
  const request = useRef(0);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const load = useCallback(async () => {
    const revision = ++request.current;
    setLoading(true);
    setError('');
    try {
      const entries = await services.listPluginMarket();
      if (revision === request.current) setItems(entries);
    } catch {
      if (revision === request.current) setError(t('pluginMarket.loadFailed'));
    } finally {
      if (revision === request.current) setLoading(false);
    }
  }, [services, t]);
  useEffect(() => {
    void load();
  }, [load]);
  const install = async (item: PluginMarketItem) => {
    if (loading || busyRef.current) return;
    busyRef.current = true;
    setBusy(item.id);
    setError('');
    setNotice('');
    try {
      const settings = await services.installMarketPlugin({
        id: item.id,
        sha256: item.sha256,
        update: item.updateAvailable,
      });
      setItems((current) =>
        current.map((entry) => {
          const local = settings.plugins.find((plugin) => plugin.id === entry.id);
          return local
            ? {
                ...entry,
                installedVersion: local.version,
                installedStatus: local.status,
                updateAvailable: entry.version === local.version ? false : entry.updateAvailable,
              }
            : entry;
        }),
      );
      const local = settings.plugins.find((plugin) => plugin.id === item.id);
      setNotice(
        t(
          local?.status === 'pending-restart'
            ? 'pluginMarket.updated'
            : 'pluginMarket.installedNotice',
        ),
      );
      notifyPluginsChanged(item.id);
    } catch {
      setError(t('pluginMarket.installFailed'));
    } finally {
      busyRef.current = false;
      setBusy(null);
    }
  };
  const selected = items.find((item) => item.id === selectedId);
  const visible = items.filter(
    (item) =>
      (category === 'all' ||
        (category === 'installed' ? item.installedVersion : item.category === category)) &&
      `${item.name} ${item.description} ${item.author}`
        .toLocaleLowerCase()
        .includes(query.trim().toLocaleLowerCase()),
  );
  const action = (item: PluginMarketItem) => {
    if (item.installedStatus === 'pending-restart')
      return (
        <Button variant="outline" size="sm" disabled>
          {t('pluginMarket.pendingRestart')}
        </Button>
      );
    if (item.installedVersion && !item.updateAvailable)
      return (
        <Button variant="outline" size="sm" onClick={onManage}>
          {t('pluginMarket.manage')}
        </Button>
      );
    return (
      <Button
        size="sm"
        disabled={loading || Boolean(busy) || !item.compatible}
        onClick={() => void install(item)}
      >
        {busy === item.id ? (
          <RefreshCw className="animate-spin" aria-hidden="true" />
        ) : (
          <Download aria-hidden="true" />
        )}
        {busy === item.id
          ? t('pluginMarket.installing')
          : !item.compatible
            ? t('pluginMarket.incompatible')
            : item.updateAvailable
              ? t('pluginMarket.update')
              : t('pluginMarket.install')}
      </Button>
    );
  };
  return (
    <section className="settings-page plugin-market-page" aria-labelledby="plugin-market-heading">
      <div className="settings-page-content">
        <header className="settings-page-header character-market-header">
          <div>
            <h1 id="plugin-market-heading">{t('chat.pluginMarket')}</h1>
            <p>{t('pluginMarket.description')}</p>
          </div>
          <div className="plugin-market-actions">
            <Button variant="outline" size="sm" asChild>
              <a
                href={
                  source === 'gitcode' ? PLUGIN_MARKET_GITCODE_REPOSITORY : PLUGIN_MARKET_REPOSITORY
                }
                target="_blank"
                rel="noreferrer"
                title={source === 'gitcode' ? 'GitCode · LimeA-Plugins' : 'GitHub · LimeA-Plugins'}
              >
                {source === 'gitcode' ? (
                  <img src={gitcodeLogo} alt="" className="size-icon-md" />
                ) : (
                  <GitHubIcon aria-hidden="true" />
                )}
                {t('pluginMarket.repository')}
              </a>
            </Button>
            <Button variant="outline" size="sm" onClick={onManage}>
              <Settings2 aria-hidden="true" />
              {t('pluginMarket.manage')}
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={loading || Boolean(busy)}
              onClick={() => void load()}
            >
              <RefreshCw aria-hidden="true" />
              {t('settings.marketRefresh')}
            </Button>
          </div>
        </header>
        {error && (
          <p role="alert" className="character-library-error">
            {error}
          </p>
        )}
        {notice && (
          <p role="status" className="character-market-notice">
            {notice}
          </p>
        )}
        {selected ? (
          <>
            <Button
              variant="ghost"
              size="sm"
              className="character-market-back"
              onClick={() => setSelectedId(null)}
            >
              <ArrowLeft aria-hidden="true" />
              {t('pluginMarket.back')}
            </Button>
            <article className="plugin-market-detail">
              <div className="plugin-market-detail-heading">
                <PluginIcon key={selected.sha256} item={selected} services={services} />
                <div>
                  <div className="plugin-market-title">
                    <h2>{selected.name}</h2>
                    <PluginTierBadge tier={selected.tier} />
                  </div>
                  <p>
                    {selected.author} · v{selected.version}
                  </p>
                </div>
                {action(selected)}
              </div>
              <p className="plugin-market-description">{selected.description}</p>
              <dl>
                <dt>{t('pluginMarket.compatibility')}</dt>
                <dd>LimeA {selected.hostVersion}</dd>
                <dt>{t('pluginMarket.currentVersion')}</dt>
                <dd>{selected.installedVersion ?? t('pluginMarket.notInstalled')}</dd>
                <dt>{t('pluginMarket.permissions')}</dt>
                <dd>{selected.permissions.join('、') || t('pluginMarket.noPermissions')}</dd>
              </dl>
              <p className="plugin-market-trust">{t('pluginMarket.trust')}</p>
            </article>
          </>
        ) : (
          <>
            <div className="plugin-market-search">
              <Search aria-hidden="true" />
              <Input
                type="search"
                aria-label={t('pluginMarket.search')}
                placeholder={t('pluginMarket.search')}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </div>
            <div
              className="plugin-market-filters"
              role="group"
              aria-label={t('pluginMarket.categories')}
            >
              {(['all', 'installed', ...pluginMarketCategories] as const).map((value) => (
                <Button
                  key={value}
                  size="sm"
                  variant={category === value ? 'secondary' : 'ghost'}
                  aria-pressed={category === value}
                  onClick={() => setCategory(value)}
                >
                  {t(`pluginMarket.${value}`)}
                </Button>
              ))}
            </div>
            {loading && !items.length ? (
              <div aria-busy="true">
                <span className="sr-only" role="status">
                  {t('pluginMarket.loading')}
                </span>
                <div aria-hidden="true" className="plugin-market-grid plugin-market-skeletons">
                  {[0, 1, 2].map((key) => (
                    <div className="plugin-market-card gap-4" key={key}>
                      <div className="flex items-center gap-3.5">
                        <Skeleton className="size-15 shrink-0 rounded-[15px]" />
                        <div className="flex flex-1 flex-col gap-2">
                          <Skeleton className="h-4 w-3/5" />
                          <Skeleton className="h-3 w-2/5" />
                        </div>
                      </div>
                      <Skeleton className="h-3 w-4/5" />
                      <footer>
                        <Skeleton className="h-3 w-1/4" />
                        <Skeleton className="h-8 w-16" />
                      </footer>
                    </div>
                  ))}
                </div>
              </div>
            ) : !visible.length && !error ? (
              <div className="character-market-empty">
                <Blocks aria-hidden="true" />
                <h2>{t(items.length ? 'pluginMarket.noMatches' : 'pluginMarket.empty')}</h2>
                <p>{t(items.length ? 'pluginMarket.searchHint' : 'pluginMarket.emptyHint')}</p>
              </div>
            ) : (
              <div className="plugin-market-grid" aria-busy={loading}>
                {visible.map((item) => (
                  <article key={item.id} className="plugin-market-card">
                    <button
                      type="button"
                      className="plugin-market-summary"
                      onClick={() => setSelectedId(item.id)}
                      aria-label={t('pluginMarket.details', { name: item.name })}
                    >
                      <PluginIcon key={item.sha256} item={item} services={services} />
                      <span>
                        <span className="plugin-market-title">
                          <strong>{item.name}</strong>
                          <PluginTierBadge tier={item.tier} />
                        </span>
                        <small>
                          {item.author} · v{item.version}
                        </small>
                      </span>
                    </button>
                    <p>{item.description}</p>
                    <footer>
                      <span>
                        {t(`pluginMarket.${item.category}`)}
                        {item.installedVersion ? ` · ${t('pluginMarket.installed')}` : ''}
                      </span>
                      {action(item)}
                    </footer>
                  </article>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}
