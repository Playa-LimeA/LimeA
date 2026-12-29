import type { CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { ANSWER_CHANCES } from '../../../../../../shared/games/draw-guess/scoring';
import type {
  FeedEntry,
  RoundView,
  SeatView,
} from '../../../../../../shared/games/draw-guess/view';

const BUBBLE_SECONDS = 4;

export interface PlayerFace {
  name: string;
  color: string;
  avatar?: string | null;
}

export function Avatar({ player, size = 'md' }: { player: PlayerFace; size?: 'sm' | 'md' | 'lg' }) {
  return (
    <span
      aria-hidden="true"
      className={`dg-avatar dg-avatar-${size}`}
      style={{ '--avatar': player.color } as CSSProperties}
    >
      {player.avatar ? <img alt="" draggable={false} src={player.avatar} /> : [...player.name][0]}
    </span>
  );
}

function latestLine(feed: readonly FeedEntry[], seat: string) {
  for (let i = feed.length - 1; i >= 0; i -= 1) {
    const entry = feed[i]!;
    if (entry.kind === 'chat' && entry.seat === seat) return entry;
  }
  return undefined;
}

export function PlayerRail({
  seats,
  faces,
  totals,
  round,
  elapsed,
}: {
  seats: readonly SeatView[];
  faces: Record<string, PlayerFace>;
  totals: Record<string, number>;
  round: RoundView;
  elapsed: number;
}) {
  const { t } = useTranslation('shell');
  return (
    <ol className="dg-rail" aria-label={t('gameCenter.drawGuess.playersLabel')}>
      {seats.map((seat) => {
        const guesser = round.guessers[seat.id];
        const painter = seat.id === round.painter;
        const line = latestLine(round.feed, seat.id);
        const showBubble =
          seat.kind === 'character' &&
          line &&
          round.phase === 'drawing' &&
          elapsed - line.at < BUBBLE_SECONDS;
        let status: string;
        let tone: string;
        if (painter) {
          status = t('gameCenter.drawGuess.status.painter');
          tone = 'painter';
        } else if (guesser?.rank !== undefined) {
          status = t('gameCenter.drawGuess.status.correct', { rank: guesser.rank });
          tone = 'correct';
        } else if (guesser && guesser.chancesLeft === 0) {
          status = t('gameCenter.drawGuess.status.out');
          tone = 'out';
        } else {
          status = t('gameCenter.drawGuess.status.thinking');
          tone = 'thinking';
        }
        const face = faces[seat.id] ?? seat;
        return (
          <li className="dg-rail-player" data-tone={tone} key={seat.id}>
            <Avatar player={face} />
            <div className="dg-rail-body">
              <span className="dg-rail-name" title={seat.name}>
                {seat.name}
              </span>
              <span className="dg-rail-status">{status}</span>
            </div>
            <div className="dg-rail-side">
              <span className="dg-rail-score">{totals[seat.id] ?? 0}</span>
              {guesser && (
                <span
                  aria-label={t('gameCenter.drawGuess.chancesLeft', { count: guesser.chancesLeft })}
                  className="dg-chances"
                  role="img"
                >
                  {Array.from({ length: ANSWER_CHANCES }, (_, index) => (
                    <i data-used={index >= guesser.chancesLeft || undefined} key={index} />
                  ))}
                </span>
              )}
            </div>
            {showBubble && line.kind === 'chat' && (
              <span className="dg-bubble" key={line.id}>
                {line.text}
              </span>
            )}
          </li>
        );
      })}
    </ol>
  );
}
