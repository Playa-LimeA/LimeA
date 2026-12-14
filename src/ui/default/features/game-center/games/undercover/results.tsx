import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { rankUndercover } from '../../../../../../shared/games/undercover/scoring';
import type {
  UndercoverPlayerTotals,
  UndercoverRevealView,
} from '../../../../../../shared/games/undercover/view';
import { SeatAvatar } from './cast';
import type { SeatActor } from './match-client';

const NEXT_DELAY_S = 6;

export type Totals = Record<string, UndercoverPlayerTotals>;

/** 一局结束：翻开两张词、每个人的身份和这局得分。还有下一局时 6 秒后自动开始。 */
export function GameEnd({
  reveal,
  seats,
  alive,
  index,
  count,
  onNext,
}: {
  reveal: UndercoverRevealView;
  seats: readonly SeatActor[];
  alive: readonly string[];
  index: number;
  count: number;
  onNext: () => void;
}) {
  const { t } = useTranslation('shell');
  const winner = reveal.winner;
  const last = index + 1 >= count;
  const [left, setLeft] = useState(NEXT_DELAY_S);
  const next = useRef(onNext);
  next.current = onNext;
  useEffect(() => {
    if (last) return;
    const timer = window.setInterval(() => setLeft((value) => value - 1), 1000);
    return () => window.clearInterval(timer);
  }, [last]);
  useEffect(() => {
    if (!last && left === 0) next.current();
  }, [last, left]);
  return (
    <div className="uc-overlay" role="dialog" aria-labelledby="uc-end-title">
      <div className="uc-sheet">
        <p className="uc-eyebrow">
          {t('gameCenter.undercover.gameOf', { index: index + 1, count })}
        </p>
        <h2 id="uc-end-title" data-winner={winner}>
          {t(`gameCenter.undercover.winner.${winner}`)}
        </h2>
        <div className="uc-words">
          <span className="uc-word-chip" data-role="civilian">
            <span>{t('gameCenter.undercover.roles.civilian')}</span>
            <strong>{reveal.civilianWord}</strong>
          </span>
          <span className="uc-word-chip" data-role="undercover">
            <span>{t('gameCenter.undercover.roles.undercover')}</span>
            <strong>{reveal.undercoverWord}</strong>
          </span>
        </div>
        <ul className="uc-score-list">
          {seats.map((seat) => {
            const score = reveal.scores[seat.id];
            const info = reveal.roles[seat.id];
            const role = info?.role ?? 'civilian';
            const word = info?.word ?? '';
            return (
              <li data-out={!alive.includes(seat.id) || undefined} key={seat.id}>
                <SeatAvatar seat={seat} size="sm" />
                <span className="uc-score-name">{seat.name}</span>
                <span className="uc-stamp uc-stamp-inline" data-role={role}>
                  {t(`gameCenter.undercover.roles.${role}`)}
                </span>
                <span className="uc-score-word">{word}</span>
                <span className="uc-score-detail">
                  {score && score.hits > 0
                    ? t('gameCenter.undercover.hits', { count: score.hits })
                    : ''}
                </span>
                <strong className="uc-score-total">+{score?.total ?? 0}</strong>
              </li>
            );
          })}
        </ul>
        <button className="uc-primary" onClick={onNext} type="button">
          {last
            ? t('gameCenter.undercover.seeTotals')
            : t('gameCenter.undercover.nextGame', { count: Math.max(0, left) })}
        </button>
      </div>
    </div>
  );
}

/** 全部局数打完后的总排名。 */
export function FinalResults({
  seats,
  totals,
  games,
  onAgain,
}: {
  seats: readonly SeatActor[];
  totals: Totals;
  games: number;
  onAgain: () => void;
}) {
  const { t } = useTranslation('shell');
  const ranked = rankUndercover(
    seats.map((seat) => ({
      id: seat.id,
      seat,
      ...(totals[seat.id] ?? { total: 0, wins: 0, hits: 0 }),
    })),
  );
  return (
    <section className="uc-final">
      <div className="uc-sheet">
        <p className="uc-eyebrow">{t('gameCenter.undercover.finalEyebrow', { count: games })}</p>
        <h2>{t('gameCenter.undercover.finalTitle', { name: ranked[0]?.seat.name ?? '' })}</h2>
        <ol className="uc-rank-list">
          {ranked.map((player) => (
            <li data-place={player.place} key={player.id}>
              <span className="uc-rank-place">{player.place}</span>
              <SeatAvatar seat={player.seat} size="sm" />
              <span className="uc-score-name">{player.seat.name}</span>
              <span className="uc-score-detail">
                {t('gameCenter.undercover.rankDetail', { wins: player.wins, hits: player.hits })}
              </span>
              <strong className="uc-score-total">{player.total}</strong>
            </li>
          ))}
        </ol>
        <button className="uc-primary" onClick={onAgain} type="button">
          {t('gameCenter.undercover.again')}
        </button>
      </div>
    </section>
  );
}
