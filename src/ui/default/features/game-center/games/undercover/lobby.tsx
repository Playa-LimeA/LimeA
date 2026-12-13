import { Volume2, VolumeX } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { estimateCalls, undercoverCount } from '../../../../../../shared/games/undercover/scoring';
import type { DemoSeat } from './demo-data';
import { Cast } from './cast';

export interface LobbySetup {
  games: 1 | 2 | 3 | 4;
  readAloud: boolean;
}

const GAME_COUNTS = [1, 2, 3, 4] as const;

/** 开局页：牌桌预览入座的人，右侧设置局数和朗读。占位版座位固定。 */
export function Lobby({
  seats,
  setup,
  onSetup,
  onStart,
}: {
  seats: readonly DemoSeat[];
  setup: LobbySetup;
  onSetup: (setup: LobbySetup) => void;
  onStart: () => void;
}) {
  const { t } = useTranslation('shell');
  const characters = seats.filter((seat) => !seat.isUser).length;
  const missingVoice = seats.filter((seat) => !seat.isUser && !seat.voice);
  return (
    <section className="uc-lobby">
      <header className="uc-lobby-head">
        <div>
          <h1>{t('gameCenter.games.undercover.name')}</h1>
          <p>{t('gameCenter.undercover.tagline')}</p>
        </div>
        <span className="uc-demo-badge">{t('gameCenter.undercover.demoBadge')}</span>
      </header>
      <div className="uc-lobby-body">
        <div className="uc-lobby-stage">
          <p className="uc-lobby-caption">
            {t('gameCenter.undercover.tableCaption', {
              count: seats.length,
              spies: undercoverCount(seats.length),
            })}
          </p>
          <Cast seats={seats} showSetup />
        </div>
        <aside className="uc-setup">
          <div className="uc-setup-row uc-setup-column">
            <span className="uc-setup-label" id="uc-games-label">
              {t('gameCenter.undercover.games')}
            </span>
            <div aria-labelledby="uc-games-label" className="uc-segmented" role="radiogroup">
              {GAME_COUNTS.map((value) => (
                <button
                  aria-checked={setup.games === value}
                  key={value}
                  onClick={() => onSetup({ ...setup, games: value })}
                  role="radio"
                  type="button"
                >
                  {t('gameCenter.undercover.gamesValue', { count: value })}
                </button>
              ))}
            </div>
          </div>
          <div className="uc-setup-row">
            <span className="uc-setup-label" id="uc-read-label">
              {t('gameCenter.undercover.readAloud')}
            </span>
            <button
              aria-checked={setup.readAloud}
              aria-labelledby="uc-read-label"
              className="uc-switch"
              onClick={() => onSetup({ ...setup, readAloud: !setup.readAloud })}
              role="switch"
              type="button"
            >
              {setup.readAloud ? (
                <Volume2 aria-hidden="true" size={14} />
              ) : (
                <VolumeX aria-hidden="true" size={14} />
              )}
              <span>
                {setup.readAloud ? t('gameCenter.undercover.on') : t('gameCenter.undercover.off')}
              </span>
            </button>
          </div>
          {setup.readAloud && missingVoice.length > 0 && (
            <p className="uc-setup-note">
              {t('gameCenter.undercover.voiceMissing', {
                names: missingVoice.map((seat) => seat.name).join('、'),
              })}
            </p>
          )}
          <div className="uc-setup-row">
            <span className="uc-setup-label">{t('gameCenter.undercover.usage')}</span>
            <span className="uc-setup-value">
              {t('gameCenter.undercover.usageValue', {
                count: estimateCalls(characters, setup.games),
              })}
            </span>
          </div>
          <p className="uc-rules">{t('gameCenter.undercover.rulesSummary')}</p>
          <button className="uc-primary" onClick={onStart} type="button">
            {t('gameCenter.undercover.start')}
          </button>
        </aside>
      </div>
    </section>
  );
}
