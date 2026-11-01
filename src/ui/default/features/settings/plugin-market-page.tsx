import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, Blocks, Download, RefreshCw, Search, Settings2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  PLUGIN_MARKET_REPOSITORY,
  type PluginMarketApi,
  type PluginMarketItem,
} from '../../../../shared/contracts/plugin-market';
import { notifyPluginsChanged } from '../../../../plugins/renderer/plugin-events';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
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
  services: PluginMarketApi;
  onManage: () => void;
}) {
  const { t } = useTranslation('shell');
  const [items, setItems] = useState<PluginMarketItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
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
    if (busyRef.current) return;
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
      notifyPluginsChanged();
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
        disabled={Boolean(busy) || !item.compatible}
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
                href={PLUGIN_MARKET_REPOSITORY}
                target="_blank"
                rel="noreferrer"
                title="GitHub · LimeA-Plugins"
              >
                {/* GitHub Octicons mark-github-16，MIT 许可，见 LICENSES/GitHub-Octicons-LICENSE.txt。 */}
                <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
                  <path d="M6.766 11.328c-2.063-.25-3.516-1.734-3.516-3.656 0-.781.281-1.625.75-2.188-.203-.515-.172-1.609.063-2.062.625-.078 1.468.25 1.968.703.594-.187 1.219-.281 1.985-.281.765 0 1.39.094 1.953.265.484-.437 1.344-.765 1.969-.687.218.422.25 1.515.046 2.047.5.593.766 1.39.766 2.203 0 1.922-1.453 3.375-3.547 3.64.531.344.89 1.094.89 1.954v1.625c0 .468.391.734.86.547C13.781 14.359 16 11.53 16 8.03 16 3.61 12.406 0 7.984 0 3.563 0 0 3.61 0 8.031a7.88 7.88 0 0 0 5.172 7.422c.422.156.828-.125.828-.547v-1.25c-.219.094-.5.156-.75.156-1.031 0-1.64-.562-2.078-1.609-.172-.422-.36-.672-.719-.719-.187-.015-.25-.093-.25-.187 0-.188.313-.328.625-.328.453 0 .844.281 1.25.86.313.452.64.655 1.031.655s.641-.14 1-.5c.266-.265.47-.5.657-.656" />
                </svg>
                {t('pluginMarket.source')}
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
        {loading ? (
          <div role="status" aria-busy="true" className="character-market-loading">
            {t('settings.marketLoading')}
          </div>
        ) : selected ? (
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
                  <h2>{selected.name}</h2>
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
              {(['all', 'installed', 'games', 'appearance', 'tools', 'other'] as const).map(
                (value) => (
                  <Button
                    key={value}
                    size="sm"
                    variant={category === value ? 'secondary' : 'ghost'}
                    aria-pressed={category === value}
                    onClick={() => setCategory(value)}
                  >
                    {t(`pluginMarket.${value}`)}
                  </Button>
                ),
              )}
            </div>
            {!visible.length && !error ? (
              <div className="character-market-empty">
                <Blocks aria-hidden="true" />
                <h2>{t(items.length ? 'pluginMarket.noMatches' : 'pluginMarket.empty')}</h2>
                <p>{t(items.length ? 'pluginMarket.searchHint' : 'pluginMarket.emptyHint')}</p>
              </div>
            ) : (
              <div className="plugin-market-grid">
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
                        <strong>{item.name}</strong>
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
