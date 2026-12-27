import { useState, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowRight, ChevronLeft, ChevronRight, Clock3, ShieldCheck, Zap } from 'lucide-react';
import type { roster } from '@/shared/games/ai-wars/roster';
import { characterNotes } from './character-notes';
import './characters.css';

const logos = import.meta.glob<string>('../../../../assets/game-center/ai-wars/duel/logo-*.svg', {
  eager: true,
  import: 'default',
  query: '?url&no-inline',
});
type Hero = keyof typeof roster;
const pages = ['profile', 'tactics'] as const;

export default function CharacterPage({
  hero,
  avatar,
  cast,
  onSelect,
}: {
  hero: Hero;
  avatar: string | undefined;
  cast: readonly Hero[];
  onSelect: (id: Hero) => void;
}) {
  const { t, i18n } = useTranslation('shell', { keyPrefix: 'gameCenter.aiWars' });
  const [view, setView] = useState<(typeof pages)[number]>('profile');
  const notes = characterNotes(hero, i18n.language.startsWith('zh'));
  const index = cast.indexOf(hero);
  const logo = logos[`../../../../assets/game-center/ai-wars/duel/logo-${hero}.svg`];
  const step = (delta: number) => onSelect(cast[(index + delta + cast.length) % cast.length]!);
  return (
    <article
      className="aw-character"
      data-character={hero}
      style={{ '--pen': notes.color, '--wash': notes.tint } as CSSProperties}
    >
      <header>
        <div className="aw-photo">
          <img src={avatar} alt="" />
        </div>
        <div className="aw-identity" aria-live="polite" aria-atomic="true">
          <h3>{t(`${hero}.name`)}</h3>
          <span>
            {t(`${hero}.style`)} · {t(`${hero}.tempo`)}
          </span>
        </div>
        <div className="aw-flip">
          <button type="button" aria-label={t('previous')} onClick={() => step(-1)}>
            <ChevronLeft aria-hidden="true" />
          </button>
          <span>
            {index + 1} / {cast.length}
          </span>
          <button type="button" aria-label={t('next')} onClick={() => step(1)}>
            <ChevronRight aria-hidden="true" />
          </button>
        </div>
      </header>
      <div className="aw-bookmarks">
        {pages.map((id) => (
          <button
            key={id}
            type="button"
            data-view={id}
            aria-pressed={id === view}
            onClick={() => setView(id)}
          >
            {t(id)}
          </button>
        ))}
      </div>
      <section
        key={hero + view}
        className="aw-notes"
        aria-label={t(`${hero}.name`) + ' · ' + t(view)}
        tabIndex={0}
      >
        {view === 'profile' ? (
          <>
            <p className="aw-bio">{t(`${hero}.bio`)}</p>
            <div>
              <h4>
                <span className="aw-label">{t('passive')}</span>
              </h4>
              <p>{notes.passive}</p>
            </div>
            <div>
              <h4>
                <span className="aw-label">{t('skill')}</span>
                <img src={logo} alt="" />
                {notes.power}
                <span className="aw-skill-cost">
                  <Zap aria-hidden="true" />
                  {t('fee', { value: notes.fee })}
                  <Clock3 aria-hidden="true" />
                  {t('cooldown', { value: notes.cooldown })}
                </span>
              </h4>
              <p>{notes.skill}</p>
            </div>
          </>
        ) : (
          <>
            <div>
              <h4>{notes.title}</h4>
              <p>{notes.start}</p>
            </div>
            <div>
              <ol className="aw-sequence">
                {notes.plays.map((name, i) => (
                  <li key={i}>
                    {i > 0 && <ArrowRight aria-hidden="true" />}
                    <span>{name}</span>
                  </li>
                ))}
              </ol>
              <p>{t(`${hero}.result`)}</p>
            </div>
            <div>
              <h4>
                <ShieldCheck aria-hidden="true" />
                {t('counter')}
              </h4>
              <p>{notes.stop}</p>
            </div>
          </>
        )}
      </section>
    </article>
  );
}
