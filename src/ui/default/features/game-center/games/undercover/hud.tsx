import { ChevronDown, ScrollText, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { DemoSeat } from './demo-data';
import type { DemoGame } from './demo-engine';
import { MatchLog } from './match-log';

/**
 * 顶部居中的悬浮条：局数、轮次、阶段、存活人数。点开后在下方展开本局记录卡片，
 * 点外面或按 Esc 收起。
 */
export function Hud({
  game,
  seats,
  gameIndex,
  games,
  readAloud,
}: {
  game: DemoGame;
  seats: readonly DemoSeat[];
  gameIndex: number;
  games: number;
  readAloud: boolean;
}) {
  const { t } = useTranslation('shell');
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener('pointerdown', onPointer);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('pointerdown', onPointer);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [open]);
  const said = game.log.filter((entry) => entry.kind !== 'vote').length;
  return (
    <div className="uc-hud" ref={root}>
      <button
        aria-controls="uc-log-card"
        aria-expanded={open}
        className="uc-hud-pill"
        onClick={() => setOpen((value) => !value)}
        type="button"
      >
        <span className="uc-hud-item">
          {t('gameCenter.undercover.gameOf', { index: gameIndex + 1, count: games })}
        </span>
        <span className="uc-hud-item">
          <strong>
            {t('gameCenter.undercover.centerLabel', {
              round: game.round + 1,
              stage: t(`gameCenter.undercover.stages.${game.stage}`),
            })}
          </strong>
        </span>
        <span className="uc-hud-item">
          {t('gameCenter.undercover.aliveCount', {
            count: game.alive.length,
            total: seats.length,
          })}
        </span>
        {readAloud && <span className="uc-hud-item">{t('gameCenter.undercover.readAloudOn')}</span>}
        <span className="uc-hud-log">
          <ScrollText aria-hidden="true" size={14} />
          {t('gameCenter.undercover.logTitle')}
          {said > 0 && <span className="uc-hud-count">{said}</span>}
          <ChevronDown aria-hidden="true" data-open={open || undefined} size={14} />
        </span>
      </button>
      {open && (
        <div className="uc-log-card" id="uc-log-card">
          <header className="uc-log-card-head">
            <h2>{t('gameCenter.undercover.logTitle')}</h2>
            <button
              aria-label={t('gameCenter.undercover.closeLog')}
              className="uc-icon-ghost"
              onClick={() => setOpen(false)}
              type="button"
            >
              <X aria-hidden="true" size={16} />
            </button>
          </header>
          <MatchLog currentRound={game.round} entries={game.log} seats={seats} />
        </div>
      )}
    </div>
  );
}
