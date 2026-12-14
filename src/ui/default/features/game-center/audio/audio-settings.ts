/** 游戏中心的声音设置：只存在这台设备的 localStorage 里，和墙纸选择一样。 */

export interface GameAudioSettings {
  sfx: boolean;
  sfxVolume: number;
  music: boolean;
  musicVolume: number;
}

export const DEFAULT_AUDIO_SETTINGS: GameAudioSettings = {
  sfx: true,
  sfxVolume: 0.7,
  music: true,
  musicVolume: 0.35,
};

export const AUDIO_SETTINGS_KEY = 'limea.gameCenter.audio';

function volume(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1
    ? value
    : fallback;
}

/** 逐项校验；缺项、类型不对或超范围的用默认值。 */
export function parseAudioSettings(raw: string | null): GameAudioSettings {
  let parsed: unknown;
  try {
    parsed = raw === null ? null : JSON.parse(raw);
  } catch {
    parsed = null;
  }
  const value = (parsed && typeof parsed === 'object' ? parsed : {}) as Record<string, unknown>;
  return {
    sfx: typeof value.sfx === 'boolean' ? value.sfx : DEFAULT_AUDIO_SETTINGS.sfx,
    sfxVolume: volume(value.sfxVolume, DEFAULT_AUDIO_SETTINGS.sfxVolume),
    music: typeof value.music === 'boolean' ? value.music : DEFAULT_AUDIO_SETTINGS.music,
    musicVolume: volume(value.musicVolume, DEFAULT_AUDIO_SETTINGS.musicVolume),
  };
}

export function readAudioSettings(): GameAudioSettings {
  try {
    return parseAudioSettings(localStorage.getItem(AUDIO_SETTINGS_KEY));
  } catch {
    return { ...DEFAULT_AUDIO_SETTINGS };
  }
}

export function saveAudioSettings(settings: GameAudioSettings): void {
  try {
    localStorage.setItem(AUDIO_SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // 存储不可用时只在这次打开窗口期间生效。
  }
}
