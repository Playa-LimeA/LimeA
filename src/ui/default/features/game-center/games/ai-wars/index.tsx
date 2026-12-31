import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, Check, ChevronRight, LockKeyhole, Trophy } from 'lucide-react';
import { RankPin, RankPreview } from './rank';
import { PackButton, useMotionPack } from './motion-pack';
import { Idle, rangesFor } from './duel/motion';
import { roster } from '@/shared/games/ai-wars/roster';
import type { SavedDeck } from '@/shared/games/ai-wars/decks';
import { useDecks } from './use-decks';
import type { GamePageProps } from '../../game-registry';
import './menu.css';

const DuelPage = lazy(() => import('./duel'));
const DeckPage = lazy(() => import('./decks'));
const CharacterPage = lazy(() => import('./characters'));

const images = import.meta.glob<string>(
  ['../../../../assets/game-center/ai-wars/menu/*.{webp,svg}', '!**/*-card.webp'],
  {
    eager: true,
    import: 'default',
    query: '?url',
  },
);
const image = (name: string) => images[`../../../../assets/game-center/ai-wars/menu/${name}`];
type Hero = keyof typeof roster;
const cast = Object.keys(roster) as Hero[];
const menu = ['play', 'decks', 'characters', 'history'] as const;
type Page = (typeof menu)[number] | 'settings' | 'rank';
const modes = ['duel', 'pair', 'trio', 'free', 'identity'] as const;
const storageKey = 'limea.ai-wars.menu';
type Preferences = { hero: Hero; idle: boolean; speech: boolean };

function useReducedMotion() {
  const [query] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)'));
  const [reduced, setReduced] = useState(query.matches);
  useEffect(() => {
    const update = () => setReduced(query.matches);
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, [query]);
  return reduced;
}

function readPreferences(): Preferences {
  try {
    const data: unknown = JSON.parse(localStorage.getItem(storageKey) ?? 'null');
    if (data && typeof data === 'object') {
      const saved = data as Partial<Preferences>;
      return {
        hero: cast.find((id) => id === saved.hero) ?? 'deepseek',
        idle: saved.idle !== false,
        speech: saved.speech !== false,
      };
    }
  } catch {
    /* Older or unavailable storage can use the defaults. */
  }
  return { hero: 'deepseek', idle: true, speech: true };
}

function Desk({ back }: { back: string }) {
  return (
    <div className="aw-props" aria-hidden="true">
      <div className="aw-keyboard">
        {Array.from({ length: 36 }, (_, i) => (
          <i key={i} />
        ))}
      </div>
      <div className="aw-mug">
        <i />
      </div>
      <div className="aw-loose">
        <img src={back} alt="" />
        <img src={back} alt="" />
      </div>
      <div className="aw-pencil" />
      <span className="aw-clip" />
    </div>
  );
}

function MenuMark({ item, back }: { item: Page; back: string }) {
  if (item === 'rank') return <RankPin />;
  if (item === 'history') return <Trophy className="aw-cup" aria-hidden="true" />;
  if (item === 'decks')
    return (
      <span className="aw-pack">
        <img alt="" src={back} />
        <img alt="" src={back} />
      </span>
    );
  return (
    <img
      src={image(
        ({ play: 'game', characters: 'characters', settings: 'settings' } as const)[item] + '.svg',
      )}
      alt=""
    />
  );
}

function Sheet({
  page,
  prefs,
  onSelect,
  onToggle,
  onDuel,
}: {
  page: Page;
  prefs: Preferences;
  onSelect: (id: Hero) => void;
  onDuel: () => void;
  onToggle: (key: 'idle' | 'speech') => void;
}) {
  const { t } = useTranslation('shell', { keyPrefix: 'gameCenter.aiWars' });
  if (page === 'rank') return <RankPreview />;
  if (page === 'play')
    return (
      <>
        <div className="aw-modes">
          {modes.map((mode) =>
            mode === 'duel' ? (
              <button key={mode} type="button" onClick={onDuel} data-mode="duel">
                <span>{t('duelTitle')}</span>
                <ChevronRight aria-hidden="true" />
              </button>
            ) : (
              <div key={mode}>
                <span>{t(`modes.${mode}`)}</span>
                <LockKeyhole aria-hidden="true" />
              </div>
            ),
          )}
        </div>
        <p>{t('unavailable')}</p>
      </>
    );
  if (page === 'characters')
    return (
      <Suspense fallback={<p>{t(`${prefs.hero}.name`)}</p>}>
        <CharacterPage
          hero={prefs.hero}
          avatar={image(prefs.hero + '.svg')}
          cast={cast}
          onSelect={onSelect}
        />
      </Suspense>
    );
  if (page === 'history')
    return (
      <>
        <Trophy className="aw-cup" aria-hidden="true" />
        <strong>{t('noMatches')}</strong>
        <p>{t('historyHint')}</p>
      </>
    );
  return (
    <div className="aw-options">
      {(['idle', 'speech'] as const).map((key) => (
        <button
          type="button"
          key={key}
          role="switch"
          aria-checked={prefs[key]}
          onClick={() => onToggle(key)}
        >
          {t(key)}
          <span>{prefs[key] && <Check />}</span>
        </button>
      ))}
    </div>
  );
}

export default function AiWars({ services, onExit }: GamePageProps) {
  const pack = useMotionPack(services);
  const [duel, setDuel] = useState<{ deck?: SavedDeck }>();
  const { t, i18n } = useTranslation('shell', { keyPrefix: 'gameCenter.aiWars' });
  const lang = i18n.language.startsWith('zh') ? 'zh' : 'en';
  const back = image(`back-${lang}.webp`)!;
  const [prefs, setPrefs] = useState(readPreferences);
  const { hero, speech, idle } = prefs;
  const reduced = useReducedMotion();
  const [page, show] = useState<Page>();
  const library = useDecks(services, page === 'decks' || !!duel);
  const [greeting, greet] = useState(0);
  const backButton = useRef<HTMLButtonElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const origin = useRef<Page | undefined>(undefined);
  function openPage(next: Page) {
    if (!page) origin.current = next;
    show(next === page ? undefined : next);
  }
  function save(next: Preferences) {
    setPrefs(next);
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
    } catch {
      /* Keep this session usable. */
    }
  }
  function selectHero(id: Hero) {
    save({ ...prefs, hero: id });
    greet(0);
  }
  useLayoutEffect(() => {
    if (duel) return;
    if (page) backButton.current?.focus({ preventScroll: true });
    else if (origin.current)
      root.current
        ?.querySelector<HTMLButtonElement>(`[data-menu="${origin.current}"]`)
        ?.focus({ preventScroll: true });
  }, [page, duel]);
  useEffect(() => {
    if (!page || page === 'decks' || duel) return;
    // The host handles Escape on the cover. An open notebook page closes first.
    function close(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        show(undefined);
      }
    }
    window.addEventListener('keydown', close, true);
    return () => window.removeEventListener('keydown', close, true);
  }, [page, duel]);

  if (duel)
    return (
      <Suspense fallback={<div className="aw-menu">{t('duelTitle')}</div>}>
        <DuelPage
          initialHero={duel.deck?.hero ?? roster[hero]}
          initialDeck={duel.deck?.id}
          library={library}
          pack={pack}
          services={services}
          onExit={onExit}
          onMenu={() => {
            setDuel(undefined);
            show(undefined);
          }}
          idle={idle}
        />
      </Suspense>
    );
  if (page === 'decks')
    return (
      <Suspense fallback={<div className="aw-menu">{t('decks')}</div>}>
        <DeckPage
          services={services}
          onExit={onExit}
          initialHero={roster[hero]}
          library={library}
          onMenu={() => show(undefined)}
          onPlay={(deck) => setDuel({ deck })}
        />
      </Suspense>
    );
  const name = t(`${hero}.name`);
  const portrait = image(hero + '.webp');
  const motion = idle && !reduced ? pack.release : undefined;
  return (
    <div ref={root} className="aw-menu" data-motion={idle} lang={lang}>
      <div className="aw-scene">
        <Desk back={back} />
        <div className="aw-journal" data-open={!!page} data-page={page}>
          <div className="aw-pages" aria-hidden="true">
            <i />
            <i />
            <i />
          </div>
          <div className="aw-cover">
            {page ? (
              <section className="aw-sheet" aria-labelledby="aw-sheet-title">
                <button
                  className="aw-back"
                  type="button"
                  ref={backButton}
                  onClick={() => show(undefined)}
                >
                  <ArrowLeft />
                  {t('back')}
                </button>
                <h2 id="aw-sheet-title">
                  <MenuMark item={page} back={back} />
                  {t(page)}
                </h2>
                <div className="aw-sheet-body">
                  <Sheet
                    page={page}
                    prefs={prefs}
                    onSelect={selectHero}
                    onDuel={() => setDuel({})}
                    onToggle={(key) => save({ ...prefs, [key]: !prefs[key] })}
                  />
                </div>
              </section>
            ) : (
              <div className="aw-front">
                <h1>
                  <img
                    className="aw-logo"
                    src={image(`title-${lang}.webp`)}
                    alt={i18n.t('gameCenter.games.ai-wars.name', { ns: 'shell' })}
                  />
                  <span className="aw-preview">{t('preview')}</span>
                </h1>
                <img className="aw-heart" src={image('heart.svg')} alt="" />
                <nav>
                  {menu.map((item) => (
                    <button
                      key={item}
                      type="button"
                      data-menu={item}
                      onClick={() => openPage(item)}
                    >
                      <MenuMark item={item} back={back} />
                      <span>{t(item)}</span>
                      <ChevronRight className="aw-chevron" aria-hidden="true" />
                    </button>
                  ))}
                </nav>
                <span className="aw-book-star" aria-hidden="true">
                  ✦
                </span>
              </div>
            )}
          </div>
          <div className="aw-rings" aria-hidden="true">
            {Array.from({ length: 6 }, (_, i) => (
              <i key={i} />
            ))}
          </div>
        </div>

        <button
          className="aw-rank"
          data-menu="rank"
          type="button"
          title={t('rank')}
          aria-label={`${t('rank')} · ${t('unranked')}`}
          aria-expanded={page === 'rank'}
          onClick={() => openPage('rank')}
        >
          <RankPin />
          <span>{t('unranked')}</span>
        </button>
        <div className="aw-cast">
          <div className="aw-shadow" />
          <button
            className="aw-hero"
            type="button"
            data-hero={hero}
            aria-label={t('talk', { name })}
            onClick={() => greet((n) => n + 1)}
          >
            {motion && rangesFor(motion, roster[hero], 0) ? (
              <Idle
                key={hero + motion.label}
                services={services}
                hero={roster[hero]}
                seat={0}
                enabled={motion}
                fallback={portrait}
                alt=""
              />
            ) : (
              <img key={hero + greeting} src={portrait} alt="" />
            )}
          </button>
          <img className="aw-shine" src={image('glint.svg')} alt="" />
          <img className="aw-shine" src={image('glint.svg')} alt="" />
          <img className="aw-shine" src={image('glint.svg')} alt="" />
          {speech && (
            <div className="aw-quote" key={hero + greeting} role="status">
              {t(`${hero}.${greeting % 2 ? 'reply' : 'hello'}`)}
            </div>
          )}
          <div className="aw-sign" aria-live="polite">
            {name}
          </div>
          <div className="aw-portraits" role="group" aria-label={t('cast')}>
            {cast.map((id) => (
              <button
                type="button"
                data-cast={id}
                key={id}
                title={t(`${id}.name`)}
                aria-pressed={hero === id}
                onClick={() => selectHero(id)}
              >
                <img src={image(id + '.svg')} alt={t(`${id}.name`)} />
              </button>
            ))}
          </div>
        </div>
        <button
          className="aw-settings"
          aria-expanded={page === 'settings'}
          aria-label={t('settings')}
          title={t('settings')}
          type="button"
          data-menu="settings"
          onClick={() => openPage('settings')}
        >
          <MenuMark item="settings" back={back} />
        </button>
        <PackButton pack={pack} />
      </div>
    </div>
  );
}
