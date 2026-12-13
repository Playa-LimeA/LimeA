import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { rankPlayers } from '../../../../../../shared/games/draw-guess/scoring';
import type { MatchView, SeatTotals } from '../../../../../../shared/games/draw-guess/view';
import { Avatar, type PlayerFace } from './players';
import { renderSegmentsToDataUrl } from './stroke-player';

const PODIUM_ORDER = [1, 0, 2];
const EMPTY: SeatTotals = { total: 0, firstCorrectCount: 0, correctCount: 0, bestPainter: 0 };

export function Results({
  view,
  faces,
  onAgain,
  onExit,
}: {
  view: MatchView;
  faces: Record<string, PlayerFace>;
  onAgain: () => void;
  onExit: () => void;
}) {
  const { t } = useTranslation('shell');
  const ranked = rankPlayers(
    view.seats.map((seat) => ({ ...(view.totals[seat.id] ?? EMPTY), id: seat.id, seat })),
  );
  const podium = PODIUM_ORDER.flatMap((index) => {
    const entry = ranked[index];
    return entry ? [entry] : [];
  });
  const gallery = useMemo(
    () =>
      (view.gallery ?? []).map((item) => ({
        ...item,
        image: item.segments.length > 0 ? renderSegmentsToDataUrl(item.segments) : '',
      })),
    [view.gallery],
  );
  return (
    <section className="dg-results">
      <h1>{t('gameCenter.drawGuess.resultsTitle')}</h1>
      <div className="dg-podium">
        {podium.map((entry) => (
          <div className="dg-podium-step" data-place={entry.place} key={entry.id}>
            <Avatar player={faces[entry.id] ?? entry.seat} size="lg" />
            <span className="dg-podium-name">{entry.seat.name}</span>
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
              <Avatar player={faces[entry.id] ?? entry.seat} size="sm" />
              <span className="dg-ranking-name">{entry.seat.name}</span>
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
            const painter = view.seats.find((seat) => seat.id === item.painter);
            return (
              <li key={item.round}>
                {item.image ? (
                  <img alt={item.answer} src={item.image} />
                ) : (
                  <span className="dg-gallery-blank" />
                )}
                <span>
                  {item.skipped ? t('gameCenter.drawGuess.skippedShort') : item.answer} ·{' '}
                  {painter?.name}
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
