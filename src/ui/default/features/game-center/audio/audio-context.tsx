import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { ReactNode } from 'react';
import type { SfxCue } from './audio-cues';
import {
  DEFAULT_AUDIO_SETTINGS,
  readAudioSettings,
  saveAudioSettings,
  type GameAudioSettings,
} from './audio-settings';
import { MUSIC, SFX, SFX_GAIN, type MusicTrack } from './cues';
import { createGameAudio, type DuckReason, type GameAudio } from './game-audio';

interface AudioContextValue {
  audio: GameAudio;
  settings: GameAudioSettings;
  setSettings: (next: GameAudioSettings) => void;
}

const silent: GameAudio = {
  play: () => undefined,
  music: () => undefined,
  duck: () => undefined,
  apply: () => undefined,
  dispose: () => undefined,
};

const GameAudioContext = createContext<AudioContextValue>({
  audio: silent,
  settings: DEFAULT_AUDIO_SETTINGS,
  setSettings: () => undefined,
});

/**
 * 在游戏中心根组件提供音频引擎。引擎第一次被用到时才创建，存在 ref 里；
 * 卸载时销毁并清空，开发模式 StrictMode 的“挂载—卸载—再挂载”之后会在下次使用时重新创建。
 */
export function GameAudioProvider({ children }: { children: ReactNode }) {
  const [settings, setSettingsState] = useState(readAudioSettings);
  const latest = useRef(settings);
  latest.current = settings;
  const engine = useRef<GameAudio | undefined>(undefined);

  const get = useCallback((): GameAudio => {
    engine.current ??= createGameAudio({
      sfx: SFX,
      sfxGain: SFX_GAIN,
      music: MUSIC,
      settings: latest.current,
    });
    return engine.current;
  }, []);

  useEffect(
    () => () => {
      engine.current?.dispose();
      engine.current = undefined;
    },
    [],
  );

  const audio = useMemo<GameAudio>(
    () => ({
      play: (cue: SfxCue) => get().play(cue),
      music: (track: string | null) => {
        // 停止音乐时不必为此创建引擎。
        if (track === null && !engine.current) return;
        get().music(track);
      },
      duck: (reason: DuckReason, on: boolean) => {
        if (!on && !engine.current) return;
        get().duck(reason, on);
      },
      apply: (next: GameAudioSettings) => engine.current?.apply(next),
      dispose: () => engine.current?.dispose(),
    }),
    [get],
  );

  const setSettings = useCallback((next: GameAudioSettings) => {
    setSettingsState(next);
    saveAudioSettings(next);
    engine.current?.apply(next);
  }, []);

  const value = useMemo(() => ({ audio, settings, setSettings }), [audio, settings, setSettings]);
  return <GameAudioContext.Provider value={value}>{children}</GameAudioContext.Provider>;
}

export function useGameAudio(): GameAudio {
  return useContext(GameAudioContext).audio;
}

export function useGameAudioSettings() {
  const { settings, setSettings } = useContext(GameAudioContext);
  return { settings, setSettings };
}

/** 打开一款游戏时放它的背景音乐，离开时淡出。 */
export function useGameMusic(track: MusicTrack | undefined): void {
  const audio = useGameAudio();
  useEffect(() => {
    if (!track) return;
    audio.music(track);
    return () => audio.music(null);
  }, [audio, track]);
}
