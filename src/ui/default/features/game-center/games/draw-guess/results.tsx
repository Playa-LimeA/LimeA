import { useTranslation } from 'react-i18next';
import { rankPlayers } from '../../../../../../shared/games/draw-guess/scoring';
import type { DemoPlayer } from './demo-data';
import { Avatar } from './players';

export interface PlayerTotals {
  total: number;
  firstCorrectCount: number;
  correctCount: number;
  fastest?: number;
  bestPainter: number;
}

export interface GalleryItem {
  painterId: string;
  answer: string;
  image: string;
}

const PODIUM_ORDER = [1, 0, 2];
const EMPTY: PlayerTotals = { total: 0, firstCorrectCount: 0, correctCount: 0, bestPainter: 0 };

export function Results({
  players,
  totals,
  gallery,
  onAgain,
  onExit,
}: {
  players: readonly DemoPlayer[];
  totals: Record<string, PlayerTotals>;
  gallery: readonly GalleryItem[];
  onAgain: () => void;
  onExit: () => void;
}) {
  const { t } = useTranslation('shell');
  const ranked = rankPlayers(
    players.map((player) => ({ ...(totals[player.id] ?? EMPTY), id: player.id, player })),
  );
  const podium = PODIUM_ORDER.flatMap((index) => {
    const entry = ranked[index];
    return entry ? [entry] : [];
  });
  return (
    <section className="dg-results">
      <h1>{t('gameCenter.drawGuess.resultsTitle')}</h1>
      <div className="dg-podium">
        {podium.map((entry) => (
          <div className="dg-podium-step" data-place={entry.place} key={entry.id}>
            <Avatar player={entry.player} size="lg" />
            <span className="dg-podium-name">{entry.player.name}</span>
            <span className="dg-podium-score">{entry.total}</span>
            <span className="dg-podium-block">{entry.place}</span>
          </div>
        ))}
      </div>
      <div className="dg-results-grid">
        <ol className="dg-ranking">
          {ranked.map((entry) => (
            <li key={entry.id}>
              <span className="dg-ranking-place">{entry.place}</span>
              <Avatar player={entry.player} size="sm" />
              <span className="dg-ranking-name">{entry.player.name}</span>
              <span className="dg-ranking-note">
                {entry.fastest !== undefined
                  ? t('gameCenter.drawGuess.highlightFastest', {
                      seconds: Math.round(entry.fastest),
                    })
                  : t('gameCenter.drawGuess.highlightNone')}
                {' · '}
                {t('gameCenter.drawGuess.highlightPainter', { points: entry.bestPainter })}
              </span>
              <strong>{entry.total}</strong>
            </li>
          ))}
        </ol>
        <ul className="dg-gallery" aria-label={t('gameCenter.drawGuess.galleryLabel')}>
          {gallery.map((item) => {
            const painter = players.find((player) => player.id === item.painterId);
            return (
              <li key={`${item.painterId}-${item.answer}`}>
                {item.image ? (
                  <img alt={item.answer} src={item.image} />
                ) : (
                  <span className="dg-gallery-blank" />
                )}
                <span>
                  {item.answer} · {painter?.name}
                </span>
              </li>
            );
          })}
        </ul>
      </div>
      <div className="dg-results-actions">
        <button className="dg-secondary" onClick={onExit} type="button">
          {t('gameCenter.back')}
        </button>
        <button className="dg-primary" onClick={onAgain} type="button">
          {t('gameCenter.drawGuess.again')}
        </button>
      </div>
    </section>
  );
}
