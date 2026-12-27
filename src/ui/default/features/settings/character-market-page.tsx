import { ScrapbookIcon } from '../../components/scrapbook-icon';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  BookOpen,
  Check,
  Download,
  LoaderCircle,
  RefreshCw,
  Search,
  UserRound,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { CharacterLibraryApi } from '../../../../shared/contracts/character-library';
import {
  CHARACTER_MARKET_GITCODE_REPOSITORY,
  CHARACTER_MARKET_REPOSITORY,
  type CharacterMarketSource,
  type CharacterMarketWork,
} from '../../../../shared/contracts/character-market';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Skeleton } from '../../components/ui/skeleton';
import { CharacterWorkIcon } from '../../components/character-work-icon';
import { GitHubIcon } from '../../components/github-icon';
import gitcodeLogo from '../../assets/gitcode.png?url';
import { CharacterMarketDetailPage } from './character-market-detail';
import './character-market.css';

type CoverPreview =
  { status: 'waiting' | 'unavailable' } | { status: 'decoding' | 'ready'; src: string };

function MarketCoverSkeleton() {
  return (
    <Skeleton
      aria-hidden="true"
      className="absolute inset-0 rounded-none"
      render={(props) => <span {...props} />}
    />
  );
}

function MarketCharacterSkeleton() {
  return (
    <div className="character-market-character">
      <div className="character-market-avatar">
        <MarketCoverSkeleton />
      </div>
      <div className="character-market-card-heading character-market-skeleton-heading">
        <Skeleton className="h-3 w-2/3" />
        <Skeleton className="h-4 w-2/5" />
      </div>
      <div className="character-market-card-description">
        <div className="grid gap-2 pt-1.5">
          <Skeleton className="h-3 w-full" />
          <Skeleton className="h-3 w-4/5" />
        </div>
      </div>
      <footer>
        <Skeleton className="h-3 w-14" />
        <Skeleton className="h-8 w-20" />
      </footer>
    </div>
  );
}

function MarketCover({
  services,
  workId,
  characterId,
  sha256,
}: {
  services: CharacterLibraryApi;
  workId: string;
  characterId: string;
  sha256: string | undefined;
}) {
  const element = useRef<HTMLSpanElement>(null);
  const [preview, setPreview] = useState<CoverPreview>({ status: 'waiting' });
  useEffect(() => {
    const target = element.current;
    if (!target || !sha256) return;
    let active = true;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        observer.disconnect();
        void services
          .getCharacterMarketCover({ workId, characterId, sha256 })
          .then((image) => {
            if (active)
              setPreview(image ? { status: 'decoding', src: image } : { status: 'unavailable' });
          })
          .catch(() => {
            if (active) setPreview({ status: 'unavailable' });
          });
      },
      { rootMargin: '160px' },
    );
    observer.observe(target);
    return () => {
      active = false;
      observer.disconnect();
    };
  }, [services, workId, characterId, sha256]);
  const src = 'src' in preview ? preview.src : null;
  const loading =
    Boolean(sha256) && (preview.status === 'waiting' || preview.status === 'decoding');
  return (
    <span ref={element} className="character-market-avatar">
      {src && (
        <img
          src={src}
          alt=""
          className={loading ? 'opacity-0' : undefined}
          loading="lazy"
          onLoad={() => setPreview({ status: 'ready', src })}
          onError={() => setPreview({ status: 'unavailable' })}
        />
      )}
      {loading && <MarketCoverSkeleton />}
      {!src && !loading && <UserRound aria-hidden="true" />}
    </span>
  );
}

export function CharacterMarketPage({
  services,
  onChange,
}: {
  services: CharacterLibraryApi;
  onChange: () => void;
}) {
  const { t } = useTranslation('shell');
  const [source, setSource] = useState<CharacterMarketSource>('github');
  const [works, setWorks] = useState<CharacterMarketWork[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [selectedCharacter, setSelectedCharacter] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [installedOnly, setInstalledOnly] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const busyRef = useRef(false);
  const request = useRef(0);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const load = useCallback(
    async (signal?: AbortSignal) => {
      const revision = ++request.current;
      setLoading(true);
      setError('');
      try {
        const value = await services.listCharacterMarket();
        if (signal?.aborted || revision !== request.current) return;
        setWorks(value.filter((work) => work.characters.length > 0));
        setSelected((current) =>
          value.some((work) => work.id === current && work.characters.length > 0) ? current : null,
        );
      } catch {
        if (!signal?.aborted && revision === request.current)
          setError(t('settings.marketLoadFailed'));
      } finally {
        if (!signal?.aborted && revision === request.current) setLoading(false);
      }
    },
    [services, t],
  );
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);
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
  const work = works.find((item) => item.characters.some((item) => item.id === selectedCharacter));
  const character = work?.characters.find((item) => item.id === selectedCharacter);
  const selectedWork = works.find((item) => item.id === selected);
  const loadingCatalog = loading && works.length === 0;
  const search = query.trim().toLocaleLowerCase();
  const visible = works.flatMap((work) =>
    work.characters
      .filter(
        (character) =>
          (!selected || selected === work.id) &&
          (!installedOnly || character.installed) &&
          `${work.name} ${character.name} ${character.description}`
            .toLocaleLowerCase()
            .includes(search),
      )
      .map((character) => ({ work, character })),
  );
  const install = async (
    work: CharacterMarketWork,
    character: CharacterMarketWork['characters'][number],
  ) => {
    if (busyRef.current || loading) return;
    busyRef.current = true;
    setBusy(character.id);
    setError('');
    setNotice('');
    try {
      await services.installMarketCharacter({
        workId: work.id,
        characterId: character.id,
        sha256: character.sha256,
      });
      setWorks((current) =>
        current.map((entry) =>
          entry.id !== work.id
            ? entry
            : {
                ...entry,
                characters: entry.characters.map((item) =>
                  item.id === character.id ? { ...item, installed: true } : item,
                ),
              },
        ),
      );
      setNotice(t('settings.marketSuccess'));
      onChange();
    } catch {
      setError(t('settings.marketInstallFailed'));
    } finally {
      busyRef.current = false;
      setBusy(null);
    }
  };
  return (
    <section
      className="settings-page character-market-page"
      aria-labelledby="character-market-heading"
    >
      <div className="settings-page-content character-market-content">
        <header className="settings-page-header character-market-header">
          <div>
            <h1 id="character-market-heading">{t('settings.marketTitle')}</h1>
            <p>{t('settings.marketDescription')}</p>
          </div>
          <div className="character-market-actions">
            <Button variant="outline" size="sm" asChild>
              <a
                href={
                  source === 'gitcode'
                    ? CHARACTER_MARKET_GITCODE_REPOSITORY
                    : CHARACTER_MARKET_REPOSITORY
                }
                target="_blank"
                rel="noreferrer"
                title={
                  source === 'gitcode' ? 'GitCode · LimeA-Characters' : 'GitHub · LimeA-Characters'
                }
              >
                {source === 'gitcode' ? (
                  <img src={gitcodeLogo} alt="" className="size-icon-md" />
                ) : (
                  <GitHubIcon aria-hidden="true" />
                )}
                {t('settings.marketRepository')}
              </a>
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={loading || Boolean(busy)}
              onClick={() => void load()}
            >
              <ScrapbookIcon name="retry-reply" fallback={RefreshCw} aria-hidden="true" />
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
        {!loadingCatalog && !works.length && !error ? (
          <div className="character-market-empty">
            <ScrapbookIcon name="read-file" fallback={BookOpen} />
            <h2>{t('settings.marketEmpty')}</h2>
            <p>{t('settings.marketEmptyDescription')}</p>
          </div>
        ) : work && character ? (
          <CharacterMarketDetailPage
            key={`${work.id}:${character.id}:${character.sha256}`}
            services={services}
            work={work}
            character={character}
            busy={Boolean(busy)}
            refreshing={loading}
            onBack={() => {
              setSelectedCharacter(null);
              setNotice('');
            }}
            onInstall={() => void install(work, character)}
          />
        ) : loadingCatalog || works.length > 0 ? (
          <>
            <div className="character-market-toolbar">
              <div className="character-market-search">
                <ScrapbookIcon name="search-content" fallback={Search} />
                <Input
                  type="search"
                  aria-label={t('settings.marketSearch')}
                  placeholder={t('settings.marketSearch')}
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                />
              </div>
              <Button
                variant={installedOnly ? 'secondary' : 'ghost'}
                size="sm"
                aria-pressed={installedOnly}
                onClick={() => setInstalledOnly((value) => !value)}
              >
                <Check aria-hidden="true" />
                {t('settings.marketInstalledOnly')}
              </Button>
            </div>
            <div
              className="character-market-works"
              data-loading={loadingCatalog}
              role="group"
              aria-label={t('settings.marketWorks')}
            >
              <button
                type="button"
                className="character-market-work"
                aria-pressed={!selected}
                onClick={() => setSelected(null)}
              >
                <ScrapbookIcon name="read-file" fallback={BookOpen} />
                {t('settings.marketAllWorks')}
              </button>
              {loadingCatalog &&
                ['w-12', 'w-10', 'w-11', 'w-8', 'w-9', 'w-14'].map((width) => (
                  <div
                    aria-hidden="true"
                    className="character-market-work pointer-events-none"
                    key={width}
                  >
                    <Skeleton className="size-6.5 shrink-0" />
                    <Skeleton className={`h-3 ${width}`} />
                  </div>
                ))}
              {works.map((item) => (
                <button
                  type="button"
                  key={item.id}
                  className="character-market-work"
                  aria-pressed={selected === item.id}
                  onClick={() => setSelected(item.id)}
                >
                  <span className="character-market-work-icon">
                    <CharacterWorkIcon
                      services={services}
                      workId={item.id}
                      revision={item.iconSha256}
                    />
                  </span>
                  <span>{item.name}</span>
                  <small>{item.characters.length}</small>
                </button>
              ))}
            </div>
            <div className="character-market-results-heading">
              <h2>{selectedWork?.name ?? t('settings.marketAllCharacters')}</h2>
            </div>
            {loadingCatalog ? (
              <>
                <span className="sr-only" role="status">
                  {t('settings.marketLoading')}
                </span>
                <div
                  aria-hidden="true"
                  className="character-market-characters character-market-skeletons pointer-events-none"
                >
                  {[0, 1, 2, 3, 4].map((key) => (
                    <MarketCharacterSkeleton key={key} />
                  ))}
                </div>
              </>
            ) : visible.length ? (
              <div className="character-market-characters" aria-busy={loading}>
                {visible.map(({ work, character }) => (
                  <article className="character-market-character" key={character.id}>
                    <button
                      type="button"
                      className="character-market-card-preview"
                      aria-label={t('settings.marketCharacterDetail', { name: character.name })}
                      onClick={() => {
                        setSelectedCharacter(character.id);
                        setNotice('');
                      }}
                    >
                      <MarketCover
                        key={`${work.id}:${character.coverSha256 ?? ''}`}
                        services={services}
                        workId={work.id}
                        characterId={character.id}
                        sha256={character.coverSha256}
                      />
                      <span className="character-market-card-heading">
                        <small>{work.name}</small>
                        <strong>{character.name}</strong>
                      </span>
                    </button>
                    <p className="character-market-card-description">
                      {character.description || t('settings.marketNoDescription')}
                    </p>
                    <footer>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                          setSelectedCharacter(character.id);
                          setNotice('');
                        }}
                      >
                        {t('settings.marketViewDetail')}
                      </Button>
                      <Button
                        size="sm"
                        variant={character.installed ? 'secondary' : 'default'}
                        disabled={character.installed || Boolean(busy) || loading}
                        aria-label={
                          busy === character.id ? t('settings.marketInstalling') : undefined
                        }
                        onClick={() => void install(work, character)}
                      >
                        {character.installed ? (
                          <Check aria-hidden="true" />
                        ) : busy === character.id ? (
                          <LoaderCircle className="animate-spin" aria-hidden="true" />
                        ) : (
                          <ScrapbookIcon
                            name="download-file"
                            fallback={Download}
                            aria-hidden="true"
                          />
                        )}
                        {character.installed
                          ? t('settings.marketInstalled')
                          : t('settings.marketInstall')}
                      </Button>
                    </footer>
                  </article>
                ))}
              </div>
            ) : (
              <div className="character-market-empty">
                <ScrapbookIcon name="search-content" fallback={Search} />
                <h2>{t('settings.marketNoMatches')}</h2>
                <p>{t('settings.marketSearchHint')}</p>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setQuery('');
                    setSelected(null);
                    setInstalledOnly(false);
                  }}
                >
                  {t('settings.marketClearFilters')}
                </Button>
              </div>
            )}
          </>
        ) : null}
      </div>
    </section>
  );
}
