import { ScrapbookIcon } from '../../components/scrapbook-icon';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Blocks, RefreshCw, Settings2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { CharacterLibraryApi } from '../../../../shared/contracts/character-library';
import type { CharacterMarketSource } from '../../../../shared/contracts/character-market';
import type { PluginManagementApi } from '../../../../shared/contracts/plugin-management';
import {
  PLUGIN_MARKET_GITCODE_REPOSITORY,
  PLUGIN_MARKET_REPOSITORY,
  type PluginMarketApi,
  type PluginMarketItem,
} from '../../../../shared/contracts/plugin-market';
import { notifyPluginsChanged } from '../../../../plugins/renderer/plugin-events';
import { Button } from '../../components/ui/button';
import { Skeleton } from '../../components/ui/skeleton';
import { GitHubIcon } from '../../components/github-icon';
import gitcodeLogo from '../../assets/gitcode.png?url';
import { PluginMarketAction } from './plugin-market-action';
import { PluginMarketCard } from './plugin-market-card';
import { PluginMarketDetail } from './plugin-market-detail';
import { PluginMarketToolbar } from './plugin-market-toolbar';
import {
  countUpdates,
  filterMarketItems,
  marketItemState,
  mergeInstalledPlugins,
  type MarketTab,
} from './plugin-market-state';
import './plugin-market.css';

type MarketServices = PluginMarketApi &
  Pick<PluginManagementApi, 'setPluginEnabled'> &
  Pick<CharacterLibraryApi, 'getCharacterMarketPreferences'>;

type Feedback = { kind: 'error' | 'notice'; key: FeedbackKey } | null;
type FeedbackKey =
  | 'pluginMarket.loadFailed'
  | 'pluginMarket.installFailed'
  | 'pluginMarket.enableFailed'
  | 'pluginMarket.installedNotice'
  | 'pluginMarket.updated'
  | 'pluginMarket.enabledNotice';

export function PluginMarketPage({
  services,
  onManage,
}: {
  services: MarketServices;
  onManage: () => void;
}) {
  const { t } = useTranslation('shell');
  const [source, setSource] = useState<CharacterMarketSource>('github');
  const [items, setItems] = useState<PluginMarketItem[]>([]);
  const [loading, setLoading] = useState(true);
  /** 同一时间只处理一个插件；ref 防止同一帧内的重复点击。 */
  const [working, setWorking] = useState<string | null>(null);
  const workingRef = useRef(false);
  const request = useRef(0);
  const [feedback, setFeedback] = useState<Feedback>(null);
  const [query, setQuery] = useState('');
  const [tab, setTab] = useState<MarketTab>('all');
  const [category, setCategory] = useState('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);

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

  const load = useCallback(async () => {
    const revision = ++request.current;
    setLoading(true);
    setFeedback(null);
    try {
      const entries = await services.listPluginMarket();
      if (revision === request.current) setItems(entries);
    } catch {
      if (revision === request.current)
        setFeedback({ kind: 'error', key: 'pluginMarket.loadFailed' });
    } finally {
      if (revision === request.current) setLoading(false);
    }
  }, [services]);
  useEffect(() => {
    void load();
  }, [load]);

  const run = async (
    item: PluginMarketItem,
    action: () => Promise<Parameters<typeof mergeInstalledPlugins>[1]>,
    success: (status: string | undefined) => FeedbackKey,
    failure: FeedbackKey,
  ) => {
    if (loading || workingRef.current) return;
    workingRef.current = true;
    setWorking(item.id);
    setFeedback(null);
    try {
      const settings = await action();
      setItems((current) => mergeInstalledPlugins(current, settings));
      const local = settings.plugins.find((plugin) => plugin.id === item.id);
      setFeedback({ kind: 'notice', key: success(local?.status) });
      notifyPluginsChanged(item.id);
    } catch {
      setFeedback({ kind: 'error', key: failure });
    } finally {
      workingRef.current = false;
      setWorking(null);
    }
  };
  const install = (item: PluginMarketItem) =>
    run(
      item,
      () =>
        services.installMarketPlugin({
          id: item.id,
          sha256: item.sha256,
          update: item.updateAvailable,
        }),
      (status) =>
        status === 'pending-restart' ? 'pluginMarket.updated' : 'pluginMarket.installedNotice',
      'pluginMarket.installFailed',
    );
  const enable = (item: PluginMarketItem) =>
    run(
      item,
      () => services.setPluginEnabled({ pluginId: item.id, enabled: true }),
      (status) =>
        status === 'pending-restart' ? 'pluginMarket.updated' : 'pluginMarket.enabledNotice',
      'pluginMarket.enableFailed',
    );

  const renderAction = (item: PluginMarketItem) => (
    <PluginMarketAction
      locked={loading || Boolean(working)}
      onEnable={() => void enable(item)}
      onInstall={() => void install(item)}
      onManage={onManage}
      state={marketItemState(item)}
      working={working === item.id}
    />
  );
  const selected = items.find((item) => item.id === selectedId);
  const visible = filterMarketItems(items, { query, tab, category });
  const repository =
    source === 'gitcode' ? PLUGIN_MARKET_GITCODE_REPOSITORY : PLUGIN_MARKET_REPOSITORY;

  return (
    <section className="settings-page plugin-market-page" aria-labelledby="plugin-market-heading">
      <div className="settings-page-content">
        <header className="settings-page-header plugin-market-header">
          <div>
            <h1 id="plugin-market-heading">{t('chat.pluginMarket')}</h1>
            <p>{t('pluginMarket.description')}</p>
          </div>
          <div className="plugin-market-actions">
            <Button variant="outline" size="sm" asChild>
              <a
                href={repository}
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
              <ScrapbookIcon name="preferences" fallback={Settings2} aria-hidden="true" />
              {t('pluginMarket.manage')}
            </Button>
            <Button
              aria-label={t('settings.marketRefresh')}
              disabled={loading || Boolean(working)}
              onClick={() => void load()}
              size="icon-sm"
              title={t('settings.marketRefresh')}
              variant="outline"
            >
              <ScrapbookIcon
                name="retry-reply"
                fallback={RefreshCw}
                aria-hidden="true"
                className={loading ? 'animate-spin' : undefined}
              />
            </Button>
          </div>
        </header>
        {feedback && (
          <p
            className={feedback.kind === 'error' ? 'plugin-market-error' : 'plugin-market-notice'}
            role={feedback.kind === 'error' ? 'alert' : 'status'}
          >
            {t(feedback.key)}
          </p>
        )}
        {selected ? (
          <PluginMarketDetail
            action={renderAction(selected)}
            item={selected}
            onBack={() => setSelectedId(null)}
            services={services}
            state={marketItemState(selected)}
          />
        ) : (
          <>
            <PluginMarketToolbar
              category={category}
              onCategoryChange={setCategory}
              onQueryChange={setQuery}
              onTabChange={setTab}
              query={query}
              tab={tab}
              updates={countUpdates(items)}
            />
            {loading && !items.length ? (
              <div aria-busy="true">
                <span className="sr-only" role="status">
                  {t('pluginMarket.loading')}
                </span>
                <div aria-hidden="true" className="plugin-market-grid plugin-market-skeletons">
                  {[0, 1, 2].map((key) => (
                    <div className="plugin-market-card" key={key}>
                      <div className="plugin-market-summary">
                        <Skeleton className="plugin-market-icon" />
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
            ) : !visible.length && feedback?.kind !== 'error' ? (
              <div className="plugin-market-empty">
                <ScrapbookIcon name="plugins" fallback={Blocks} />
                <h2>{t(items.length ? 'pluginMarket.noMatches' : 'pluginMarket.empty')}</h2>
                <p>{t(items.length ? 'pluginMarket.searchHint' : 'pluginMarket.emptyHint')}</p>
              </div>
            ) : (
              <div className="plugin-market-grid" aria-busy={loading}>
                {visible.map((item) => (
                  <PluginMarketCard
                    action={renderAction(item)}
                    item={item}
                    key={item.id}
                    onOpen={() => setSelectedId(item.id)}
                    services={services}
                    showCategory={category === 'all'}
                  />
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}
