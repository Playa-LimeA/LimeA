import { Download, FileUp, Play, RefreshCw, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { DesktopApi } from '../../../../../../shared/contracts/app';
import type { GameCenterErrorCode } from '../../../../../../shared/contracts/game-center';
import type {
  MysteryCatalogItem,
  MysteryMatchSummary,
  MysteryScriptSummary,
} from '../../../../../../shared/games/mystery-script/view';
import homeBanner from '../../../../assets/game-center/mystery-script/home-banner.webp';
import hostAvatar from '../../../../assets/game-center/mystery-script/host-avatar.webp';
import { errorCode, errorText, request } from './match-client';

type Tab = 'local' | 'download';

/** 剧本杀首页：继续中的对局、已安装剧本、在线剧本库和本地导入（设计第 8 节）。 */
export function Library({
  services,
  onOpenScript,
  onResume,
}: {
  services: DesktopApi;
  onOpenScript: (script: MysteryScriptSummary) => void;
  onResume: (matchId: string) => void;
}) {
  const { t } = useTranslation();
  const [installed, setInstalled] = useState<MysteryScriptSummary[]>();
  const [matches, setMatches] = useState<MysteryMatchSummary[]>([]);
  const [catalog, setCatalog] = useState<MysteryCatalogItem[] | 'failed'>();
  const [covers, setCovers] = useState<Record<string, string | null>>({});
  const [working, setWorking] = useState<string>();
  const [error, setError] = useState<GameCenterErrorCode>();
  const [tab, setTab] = useState<Tab>('local');

  const loadInstalled = useCallback(async () => {
    const [scripts, list] = await Promise.all([
      request(services, { op: 'list-scripts' }),
      request(services, { op: 'list-matches' }),
    ]);
    if (scripts.op === 'mystery-scripts') setInstalled(scripts.scripts);
    if (list.op === 'list-matches' && list.game === 'mystery-script')
      setMatches(
        list.matches.filter((item) => item.status === 'active' || item.status === 'paused'),
      );
  }, [services]);

  const loadCatalog = useCallback(async () => {
    setCatalog(undefined);
    try {
      const response = await request(services, { op: 'catalog' });
      if (response.op !== 'mystery-catalog') return;
      setCatalog(response.items);
      for (const item of response.items.filter((entry) => entry.hasCover))
        void request(services, { op: 'catalog-cover', scriptId: item.id, sha256: item.sha256 })
          .then((cover) => {
            if (cover.op === 'mystery-cover')
              setCovers((current) => ({ ...current, [item.id]: cover.dataUrl }));
          })
          .catch(() => undefined);
    } catch {
      setCatalog('failed');
    }
  }, [services]);

  useEffect(() => {
    void loadInstalled().catch(() => setInstalled([]));
    void loadCatalog();
  }, [loadCatalog, loadInstalled]);

  const run = async (key: string, task: () => Promise<unknown>) => {
    setWorking(key);
    setError(undefined);
    try {
      await task();
      await loadInstalled();
    } catch (failure) {
      setError(errorCode(failure));
    } finally {
      setWorking(undefined);
    }
  };

  const install = (item: MysteryCatalogItem) =>
    run(item.id, async () => {
      await request(services, { op: 'install-script', scriptId: item.id, sha256: item.sha256 });
      await loadCatalog();
    });

  const updates = Array.isArray(catalog)
    ? catalog.filter((item) => item.updateAvailable).length
    : 0;
  const tabs: { id: Tab; label: string; count?: number; dot?: boolean }[] = [
    {
      id: 'local',
      label: t('gameCenter.mysteryScript.tabLocal'),
      ...(installed ? { count: installed.length } : {}),
    },
    {
      id: 'download',
      label: t('gameCenter.mysteryScript.tabDownload'),
      ...(Array.isArray(catalog) ? { count: catalog.length } : {}),
      dot: updates > 0,
    },
  ];

  return (
    <section className="ms-home">
      <header className="ms-home-head">
        <div className="ms-home-banner">
          <img alt="" draggable={false} src={homeBanner} />
        </div>
        <div className="ms-home-bar">
          <img alt="" className="ms-home-avatar" draggable={false} src={hostAvatar} />
          <h1 className="ms-visually-hidden">{t('gameCenter.mysteryScript.homeTitle')}</h1>
          <div className="ms-tabs" role="tablist">
            {tabs.map((item) => (
              <button
                aria-controls={`ms-tab-${item.id}`}
                aria-selected={tab === item.id}
                className="ms-tab"
                id={`ms-tab-button-${item.id}`}
                key={item.id}
                onClick={() => setTab(item.id)}
                role="tab"
                type="button"
              >
                {item.label}
                {item.count !== undefined ? (
                  <span className="ms-tab-count">{item.count}</span>
                ) : null}
                {item.dot ? (
                  <span
                    className="ms-tab-dot"
                    title={t('gameCenter.mysteryScript.updateAvailable')}
                  />
                ) : null}
              </button>
            ))}
          </div>
        </div>
      </header>
      <div
        aria-labelledby={`ms-tab-button-${tab}`}
        className="ms-library"
        id={`ms-tab-${tab}`}
        role="tabpanel"
      >
        {tab === 'local' ? (
          <>
            {matches.length > 0 ? (
              <>
                <h2 className="ms-section">{t('gameCenter.mysteryScript.continueMatches')}</h2>
                <ul className="ms-resume-list">
                  {matches.map((item) => (
                    <li key={item.id}>
                      <button className="ms-resume" onClick={() => onResume(item.id)} type="button">
                        <Play aria-hidden="true" size={16} />
                        <span className="ms-resume-title">{item.title}</span>
                        <span className="ms-muted">{item.seatNames.join('、')}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            ) : null}

            <div className="ms-section-row">
              <h2 className="ms-section">{t('gameCenter.mysteryScript.installed')}</h2>
              <button
                className="ms-ghost"
                disabled={working === 'import'}
                onClick={() => void run('import', () => request(services, { op: 'import-script' }))}
                type="button"
              >
                <FileUp aria-hidden="true" size={16} />
                {working === 'import'
                  ? t('gameCenter.mysteryScript.importing')
                  : t('gameCenter.mysteryScript.importFile')}
              </button>
            </div>
            {installed === undefined ? (
              <p className="ms-muted">{t('gameCenter.mysteryScript.loading')}</p>
            ) : installed.length === 0 ? (
              <p className="ms-muted">{t('gameCenter.mysteryScript.noInstalled')}</p>
            ) : (
              <ul className="ms-grid">
                {installed.map((script) => (
                  <li className="ms-card" key={script.scriptId}>
                    <button
                      className="ms-card-open"
                      disabled={script.broken}
                      onClick={() => onOpenScript(script)}
                      type="button"
                    >
                      <span className="ms-cover">
                        {script.cover ? <img alt="" draggable={false} src={script.cover} /> : null}
                      </span>
                      <span className="ms-card-title">{script.title}</span>
                      <span className="ms-card-meta">
                        <span className="ms-badge" data-rating={script.rating}>
                          {t(`gameCenter.mysteryScript.rating.${script.rating}`)}
                        </span>
                        {t('gameCenter.mysteryScript.players', { count: script.players })}
                        {' · '}
                        {t('gameCenter.mysteryScript.duration', {
                          min: script.durationMinutes[0],
                          max: script.durationMinutes[1],
                        })}
                      </span>
                      {script.broken ? (
                        <span className="ms-error-text">
                          {t('gameCenter.mysteryScript.broken')}
                        </span>
                      ) : null}
                    </button>
                    {script.source !== 'builtin' ? (
                      <button
                        aria-label={t('gameCenter.mysteryScript.remove')}
                        className="ms-icon-button"
                        disabled={working === `remove:${script.scriptId}`}
                        onClick={() =>
                          void run(`remove:${script.scriptId}`, () =>
                            request(services, { op: 'remove-script', scriptId: script.scriptId }),
                          )
                        }
                        title={t('gameCenter.mysteryScript.remove')}
                        type="button"
                      >
                        <Trash2 aria-hidden="true" size={15} />
                      </button>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </>
        ) : (
          <>
            <div className="ms-section-row">
              <p className="ms-muted">{t('gameCenter.mysteryScript.libraryHint')}</p>
              <button className="ms-ghost" onClick={() => void loadCatalog()} type="button">
                <RefreshCw aria-hidden="true" size={15} />
                {t('gameCenter.mysteryScript.refresh')}
              </button>
            </div>
            {catalog === undefined ? (
              <p className="ms-muted">{t('gameCenter.mysteryScript.loading')}</p>
            ) : catalog === 'failed' ? (
              <p className="ms-muted">{t('gameCenter.mysteryScript.catalogFailed')}</p>
            ) : catalog.length === 0 ? (
              <p className="ms-muted">{t('gameCenter.mysteryScript.catalogEmpty')}</p>
            ) : (
              <ul className="ms-grid">
                {catalog.map((item) => (
                  <li className="ms-card" key={item.id}>
                    <div className="ms-card-open" aria-disabled="true">
                      <span className="ms-cover">
                        {covers[item.id] ? (
                          <img alt="" draggable={false} src={covers[item.id]!} />
                        ) : null}
                      </span>
                      <span className="ms-card-title">{item.title}</span>
                      <span className="ms-card-meta">
                        <span className="ms-badge" data-rating={item.rating}>
                          {t(`gameCenter.mysteryScript.rating.${item.rating}`)}
                        </span>
                        {t('gameCenter.mysteryScript.players', { count: item.players })}
                        {' · '}
                        {t('gameCenter.mysteryScript.duration', {
                          min: item.durationMinutes[0],
                          max: item.durationMinutes[1],
                        })}
                      </span>
                      <span className="ms-card-summary">{item.summary}</span>
                    </div>
                    <div className="ms-card-actions">
                      {!item.compatible ? (
                        <span className="ms-muted">
                          {t('gameCenter.mysteryScript.incompatible')}
                        </span>
                      ) : item.installedVersion && !item.updateAvailable ? (
                        <span className="ms-muted">
                          {t('gameCenter.mysteryScript.installedTag')}
                        </span>
                      ) : (
                        <button
                          className="ms-primary ms-small"
                          disabled={working !== undefined}
                          onClick={() => void install(item)}
                          type="button"
                        >
                          <Download aria-hidden="true" size={15} />
                          {item.updateAvailable
                            ? t('gameCenter.mysteryScript.update')
                            : t('gameCenter.mysteryScript.install')}
                        </button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
        {error ? (
          <p className="ms-toast" role="alert">
            {errorText(t, error)}
          </p>
        ) : null}
      </div>
    </section>
  );
}
