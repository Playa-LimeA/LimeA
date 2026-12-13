import type { CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { ANSWER_CHANCES } from '../../../../../../shared/games/draw-guess/scoring';
import type { DemoPlayer } from './demo-data';
import type { RoundState } from './round-state';

const BUBBLE_SECONDS = 4;

export function Avatar({ player, size = 'md' }: { player: DemoPlayer; size?: 'sm' | 'md' | 'lg' }) {
  return (
    <span
      aria-hidden="true"
      className={`dg-avatar dg-avatar-${size}`}
      style={{ '--avatar': player.color } as CSSProperties}
    >
      {player.initial}
    </span>
  );
}

export function PlayerRail({
  players,
  totals,
  round,
  elapsed,
}: {
  players: readonly DemoPlayer[];
  totals: Record<string, number>;
  round: RoundState;
  elapsed: number;
}) {
  const { t } = useTranslation('shell');
  return (
    <ol className="dg-rail" aria-label={t('gameCenter.drawGuess.playersLabel')}>
      {players.map((player) => {
        const guesser = round.guessers[player.id];
        const painter = player.id === round.painterId;
        const bubble = round.bubbles[player.id];
        const showBubble = bubble && elapsed - bubble.at < BUBBLE_SECONDS;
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
        return (
          <li className="dg-rail-player" data-tone={tone} key={player.id}>
            <Avatar player={player} />
            <div className="dg-rail-body">
              <span className="dg-rail-name">{player.name}</span>
              <span className="dg-rail-status">{status}</span>
            </div>
            <div className="dg-rail-side">
              <span className="dg-rail-score">{totals[player.id] ?? 0}</span>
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
            {showBubble && (
              <span className="dg-bubble" key={bubble.at}>
                {bubble.text}
              </span>
            )}
          </li>
        );
      })}
    </ol>
  );
}
