import { useId } from 'react';
import type { CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import type { GameAudioSettings } from './audio-settings';
import { useGameAudioSettings } from './audio-context';
import { MUSIC_CREDITS } from './cues';

/** 游戏中心设置里的“声音”一页：音效和音乐各一个开关加音量，底部列出音乐来源。 */
export function SoundSection() {
  const { t } = useTranslation('shell');
  const { settings, setSettings } = useGameAudioSettings();
  const update = (patch: Partial<GameAudioSettings>) => setSettings({ ...settings, ...patch });
  return (
    <>
      <h3 className="gc-settings-section">{t('gameCenter.settings.soundGroup')}</h3>
      <div className="gc-settings-card gc-sound-card">
        <SoundRow
          enabled={settings.sfx}
          label={t('gameCenter.settings.sfx')}
          onToggle={(sfx) => update({ sfx })}
          onVolume={(sfxVolume) => update({ sfxVolume })}
          volume={settings.sfxVolume}
          volumeLabel={t('gameCenter.settings.sfxVolume')}
        />
        <SoundRow
          enabled={settings.music}
          label={t('gameCenter.settings.music')}
          onToggle={(music) => update({ music })}
          onVolume={(musicVolume) => update({ musicVolume })}
          volume={settings.musicVolume}
          volumeLabel={t('gameCenter.settings.musicVolume')}
        />
      </div>
      <p className="gc-settings-footnote">{t('gameCenter.settings.soundNote')}</p>
      <h3 className="gc-settings-section">{t('gameCenter.settings.musicCredits')}</h3>
      <ul className="gc-settings-card gc-sound-credits">
        {MUSIC_CREDITS.map((credit) => (
          <li key={credit.track}>
            <span className="gc-sound-credit-game">
              {t(`gameCenter.games.${credit.track}.name`)}
            </span>
            <span>
              <a href={credit.url} rel="noreferrer" target="_blank">
                “{credit.title}”
              </a>{' '}
              Kevin MacLeod (incompetech.com)
            </span>
            <span className="gc-sound-credit-license">
              <a
                href="https://creativecommons.org/licenses/by/4.0/"
                rel="noreferrer"
                target="_blank"
              >
                CC BY 4.0
              </a>
              {' · '}
              {t('gameCenter.settings.musicCreditChange')}
            </span>
          </li>
        ))}
      </ul>
      <p className="gc-settings-footnote">{t('gameCenter.settings.sfxCredit')}</p>
    </>
  );
}

function SoundRow({
  label,
  volumeLabel,
  enabled,
  volume,
  onToggle,
  onVolume,
}: {
  label: string;
  volumeLabel: string;
  enabled: boolean;
  volume: number;
  onToggle: (on: boolean) => void;
  onVolume: (value: number) => void;
}) {
  const id = useId();
  const percent = Math.round(volume * 100);
  return (
    <div className="gc-sound-row" data-enabled={enabled || undefined}>
      <span className="gc-sound-label" id={`${id}-label`}>
        {label}
      </span>
      <button
        aria-checked={enabled}
        aria-labelledby={`${id}-label`}
        className="gc-sound-switch"
        onClick={() => onToggle(!enabled)}
        role="switch"
        type="button"
      >
        <span aria-hidden="true" />
      </button>
      <input
        aria-label={volumeLabel}
        aria-valuetext={`${percent}%`}
        className="gc-sound-slider"
        disabled={!enabled}
        max={100}
        min={0}
        onChange={(event) => onVolume(Number(event.target.value) / 100)}
        step={5}
        style={{ '--fill': `${percent}%` } as CSSProperties}
        type="range"
        value={percent}
      />
      <span className="gc-sound-value">{percent}%</span>
    </div>
  );
}
