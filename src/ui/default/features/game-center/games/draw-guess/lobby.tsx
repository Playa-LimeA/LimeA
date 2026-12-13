import { Plus } from 'lucide-react';
import type { CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import icon from '../../../../assets/game-center/draw-guess/icon.jpg';
import {
  BANTER_SAMPLES,
  DEMO_ESTIMATED_CALLS,
  type BanterLevel,
  type DemoPlayer,
} from './demo-data';
import { Avatar } from './players';

const SEATS = 6;
const LEVELS: BanterLevel[] = [0, 1, 2, 3];
const LEVEL_KEYS = ['off', 'mild', 'buddy', 'savage'] as const;

export function Lobby({
  players,
  rounds,
  banter,
  onBanter,
  onStart,
}: {
  players: readonly DemoPlayer[];
  rounds: number;
  banter: BanterLevel;
  onBanter: (level: BanterLevel) => void;
  onStart: () => void;
}) {
  const { t } = useTranslation('shell');
  return (
    <section className="dg-lobby">
      <header className="dg-lobby-head">
        <img alt="" className="dg-lobby-icon" draggable={false} src={icon} />
        <div>
          <h1>{t('gameCenter.games.draw-guess.name')}</h1>
          <p>{t('gameCenter.drawGuess.lobbyTagline')}</p>
        </div>
        <span className="dg-demo-badge">{t('gameCenter.drawGuess.demoBadge')}</span>
      </header>
      <div className="dg-lobby-body">
        <div className="dg-table" aria-label={t('gameCenter.drawGuess.seatsLabel')} role="list">
          <div className="dg-table-top" aria-hidden="true">
            <span>{t('gameCenter.drawGuess.tableCaption', { count: players.length })}</span>
          </div>
          {Array.from({ length: SEATS }, (_, index) => {
            const player = players[index];
            const style = { '--seat': index } as CSSProperties;
            if (!player)
              return (
                <button
                  className="dg-seat dg-seat-empty"
                  disabled
                  key={index}
                  role="listitem"
                  style={style}
                  title={t('gameCenter.drawGuess.inviteLater')}
                  type="button"
                >
                  <span className="dg-seat-plus">
                    <Plus aria-hidden="true" size={20} />
                  </span>
                  <span className="dg-seat-name">{t('gameCenter.drawGuess.invite')}</span>
                </button>
              );
            return (
              <div className="dg-seat" key={player.id} role="listitem" style={style}>
                <Avatar player={player} size="lg" />
                <span className="dg-seat-name">{player.name}</span>
                <span className="dg-seat-tag">{player.tagline}</span>
              </div>
            );
          })}
        </div>
        <aside className="dg-setup dg-taped" data-tape="center">
          <div className="dg-setup-row">
            <span className="dg-setup-label">{t('gameCenter.drawGuess.rounds')}</span>
            <span className="dg-setup-value">
              {t('gameCenter.drawGuess.roundsValue', { count: rounds })}
            </span>
          </div>
          <div className="dg-setup-row dg-setup-column">
            <span className="dg-setup-label" id="dg-banter-label">
              {t('gameCenter.drawGuess.banter')}
            </span>
            <div aria-labelledby="dg-banter-label" className="dg-segmented" role="radiogroup">
              {LEVELS.map((level) => (
                <button
                  aria-checked={banter === level}
                  key={level}
                  onClick={() => onBanter(level)}
                  role="radio"
                  type="button"
                >
                  {t(`gameCenter.drawGuess.banterLevels.${LEVEL_KEYS[level]}`)}
                </button>
              ))}
            </div>
            <p className="dg-banter-sample">{BANTER_SAMPLES[banter]}</p>
          </div>
          <div className="dg-setup-row">
            <span className="dg-setup-label">{t('gameCenter.drawGuess.model')}</span>
            <span className="dg-setup-value dg-muted">{t('gameCenter.drawGuess.modelValue')}</span>
          </div>
          <div className="dg-setup-row">
            <span className="dg-setup-label">{t('gameCenter.drawGuess.usage')}</span>
            <span className="dg-setup-value">
              {t('gameCenter.drawGuess.usageValue', { count: DEMO_ESTIMATED_CALLS })}
            </span>
          </div>
          <p className="dg-rules">{t('gameCenter.drawGuess.rulesSummary')}</p>
          <button className="dg-primary" onClick={onStart} type="button">
            {t('gameCenter.drawGuess.start')}
          </button>
        </aside>
      </div>
    </section>
  );
}
