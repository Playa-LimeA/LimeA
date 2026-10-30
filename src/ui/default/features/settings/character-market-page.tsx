import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, BookOpen, Download, RefreshCw, UserRound } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { CharacterLibraryApi } from '../../../../shared/contracts/character-library';
import type { CharacterMarketWork } from '../../../../shared/contracts/character-market';
import { Button } from '../../components/ui/button';
import honkai3 from '../../assets/character-works/honkai-impact-3rd.webp?url';
import starRail from '../../assets/character-works/honkai-star-rail.webp?url';
import zenless from '../../assets/character-works/zenless-zone-zero.webp?url';
import wuthering from '../../assets/character-works/wuthering-waves.webp?url';
import aether from '../../assets/character-works/aether-gazer.webp?url';
import ananta from '../../assets/character-works/ananta.webp?url';
import genshin from '../../assets/character-works/genshin-impact.webp?url';
import { CharacterMarketDetailPage } from './character-market-detail';
import './character-market.css';

const icons: Record<string, string> = {
  'honkai-impact-3rd': honkai3,
  'honkai-star-rail': starRail,
  'zenless-zone-zero': zenless,
  'wuthering-waves': wuthering,
  'aether-gazer': aether,
  ananta,
  'genshin-impact': genshin,
};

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
  const [preview, setPreview] = useState<{ sha256: string; src: string | null } | null>(null);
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
            if (active) setPreview({ sha256, src: image });
          })
          .catch(() => {});
      },
      { rootMargin: '160px' },
    );
    observer.observe(target);
    return () => {
      active = false;
      observer.disconnect();
    };
  }, [services, workId, characterId, sha256]);
  const src = preview && preview.sha256 === sha256 ? preview.src : null;
  return (
    <span ref={element} className="character-market-avatar">
      {src ? <img src={src} alt="" loading="lazy" /> : <UserRound aria-hidden="true" />}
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
  const [works, setWorks] = useState<CharacterMarketWork[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [selectedCharacter, setSelectedCharacter] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const value = await services.listCharacterMarket();
      setWorks(value.filter((work) => work.characters.length > 0));
      setSelected((current) =>
        value.some((work) => work.id === current && work.characters.length > 0) ? current : null,
      );
    } catch {
      setError(t('settings.marketLoadFailed'));
    } finally {
      setLoading(false);
    }
  }, [services, t]);
  useEffect(() => {
    void load();
  }, [load]);
  const work = works.find((item) => item.id === selected);
  const character = work?.characters.find((item) => item.id === selectedCharacter);
  const install = async (character: CharacterMarketWork['characters'][number]) => {
    if (!work || busy) return;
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
          <Button
            variant="outline"
            size="sm"
            disabled={loading || Boolean(busy)}
            onClick={() => void load()}
          >
            <RefreshCw aria-hidden="true" />
            {t('settings.marketRefresh')}
          </Button>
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
        ) : !works.length && !error ? (
          <div className="character-market-empty">
            <BookOpen aria-hidden="true" />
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
            onBack={() => {
              setSelectedCharacter(null);
              setNotice('');
            }}
            onInstall={() => void install(character)}
          />
        ) : work ? (
          <>
            <Button
              variant="ghost"
              size="sm"
              className="character-market-back"
              onClick={() => {
                setSelected(null);
                setSelectedCharacter(null);
                setNotice('');
              }}
            >
              <ArrowLeft aria-hidden="true" />
              {t('settings.marketBack')}
            </Button>
            <div className="character-market-work-heading">
              {icons[work.id] ? (
                <img src={icons[work.id]} alt="" />
              ) : (
                <BookOpen aria-hidden="true" />
              )}
              <div>
                <h2>{work.name}</h2>
                <p>{t('settings.marketCount', { count: work.characters.length })}</p>
              </div>
            </div>
            <div className="character-market-characters">
              {work.characters.map((character) => (
                <article className="character-market-character" key={character.id}>
                  <MarketCover
                    services={services}
                    workId={work.id}
                    characterId={character.id}
                    sha256={character.coverSha256}
                  />
                  <div className="character-market-character-info">
                    <h3>{character.name}</h3>
                    <p>{character.description}</p>
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setSelectedCharacter(character.id);
                      setNotice('');
                    }}
                  >
                    {t('settings.marketViewDetail')}
                  </Button>
                  <Button
                    size="sm"
                    variant={character.installed ? 'outline' : 'default'}
                    disabled={character.installed || Boolean(busy)}
                    onClick={() => void install(character)}
                  >
                    {!character.installed && <Download aria-hidden="true" />}
                    {character.installed
                      ? t('settings.marketInstalled')
                      : busy === character.id
                        ? t('settings.marketInstalling')
                        : t('settings.marketInstall')}
                  </Button>
                </article>
              ))}
            </div>
          </>
        ) : (
          <div className="character-market-works">
            {works.map((item) => (
              <button
                type="button"
                key={item.id}
                className="character-market-work"
                onClick={() => setSelected(item.id)}
              >
                {icons[item.id] ? (
                  <img src={icons[item.id]} alt="" />
                ) : (
                  <span className="character-market-work-icon">
                    <BookOpen aria-hidden="true" />
                  </span>
                )}
                <span>
                  <strong>{item.name}</strong>
                  <small>{t('settings.marketCount', { count: item.characters.length })}</small>
                </span>
              </button>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
