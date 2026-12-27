import { useTranslation } from 'react-i18next';
import { Zap } from 'lucide-react';
import type { Card } from '@/shared/games/ai-wars/engine';
import { keywordNotes } from '@/shared/games/ai-wars/keywords';

const files = import.meta.glob<string>(
  '../../../../../assets/game-center/ai-wars/{menu,duel}/*.{webp,svg}',
  { eager: true, query: '?url&no-inline', import: 'default' },
);
const paths = Object.fromEntries(
  Object.entries(files).map(([path, url]) => [path.split('/').pop(), url]),
);
export const art = (key: string) => paths[key + '.webp'];
export const icon = (key: string) => paths[key + '.svg'];
export const portrait = (hero: string) => art(hero.toLowerCase());
export function useText() {
  const { i18n } = useTranslation('shell');
  return (zh: string, en: string) => (i18n.language.startsWith('zh') ? zh : en);
}

export function Face({ card }: { card: Pick<Card, 'title' | 'effect' | 'id'> }) {
  const src = art(card.id);
  if (src) return <img className="aw-face" src={src} alt={card.title} draggable={false} />;
  return (
    <span className="aw-face aw-coin">
      <b>0</b>
      <Zap fill="#ffe55b" />
      <strong>{card.title}</strong>
      <small>{card.effect}</small>
    </span>
  );
}

export function KeywordNotes({ notes }: { notes: ReturnType<typeof keywordNotes> }) {
  if (!notes.length) return null;
  return (
    <div className="aw-keywords">
      {notes.map(({ label, text }) => (
        <div key={label}>
          <b>{label}</b>
          <p>{text}</p>
        </div>
      ))}
    </div>
  );
}

export function ExplainedFace({ card }: { card: Card }) {
  return (
    <>
      <Face card={card} />
      <KeywordNotes notes={keywordNotes(card.effect)} />
    </>
  );
}
