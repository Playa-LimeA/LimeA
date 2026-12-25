import { useEffect, useRef, useState } from 'react';
import { useGameAudioSettings } from '../../audio/audio-context';
import type { JourneyAudio } from './journey-audio';
import { auditions } from './journey-cues';

export function SoundPage({
  audio,
  images,
}: {
  audio: JourneyAudio;
  images: Record<string, string>;
}) {
  const { settings, setSettings } = useGameAudioSettings();
  const input = useRef<HTMLInputElement>(null);
  const [playing, setPlaying] = useState<number>();
  const audible = settings.sfx && settings.sfxVolume > 0;
  const play = audio.play;
  useEffect(() => {
    if (playing === undefined) return;
    if (!audible) {
      setPlaying(undefined);
      return;
    }
    const { events } = auditions[playing]!;
    const stop = () => setPlaying(undefined);
    const timers = events.map(([at, cue]) => window.setTimeout(() => play(cue), at));
    timers.push(window.setTimeout(stop, events.at(-1)![0] + 650));
    document.addEventListener('visibilitychange', stop);
    return () => {
      for (const id of timers) window.clearTimeout(id);
      document.removeEventListener('visibilitychange', stop);
    };
  }, [playing, play, audible]);

  function volume(music: boolean) {
    const name = music ? '背景音乐' : '游戏音效';
    const enabled = music ? settings.music && settings.musicVolume > 0 : audible;
    const key = music ? 'musicVolume' : 'sfxVolume';
    const percent = Math.round(settings[key] * 100);
    return (
      <>
        <div className="jl-audio-head">
          <h2>
            <img
              src={
                music
                  ? images.MiniMax
                  : images['trip-speech-synthesis'] || images['card-announcement']
              }
              alt=""
            />
            {name}
          </h2>
          <button
            id={music ? 'musicSwitch' : 'soundSwitch'}
            aria-pressed={enabled}
            aria-label={name}
            onClick={() => {
              if (music)
                setSettings({
                  ...settings,
                  music: !enabled,
                  musicVolume: settings.musicVolume || 0.35,
                });
              else audio.soundEnabled(true);
            }}
          >
            {enabled ? '已开启' : '已关闭'}
          </button>
        </div>
        <label className="jl-volume">
          音量
          <input
            type="range"
            min={0}
            max={100}
            aria-label={name + '音量'}
            value={percent}
            onChange={(e) => setSettings({ ...settings, [key]: e.target.valueAsNumber / 100 })}
          />
          <b>{percent}%</b>
        </label>
      </>
    );
  }
  return (
    <div className="jl-audio">
      <section className="jl-samples">
        {volume(false)}
        <div className="jl-pad">
          {auditions.map(({ title, icon }, i) => (
            <button
              key={title}
              id={i === 0 ? 'soundTest' : undefined}
              data-listen={i}
              aria-label={'试听' + title}
              aria-pressed={playing === i}
              disabled={!audible}
              onClick={() => setPlaying(playing === i ? undefined : i)}
            >
              <img src={images[icon]} alt="" />
              <span>{title}</span>
            </button>
          ))}
        </div>
        <small role="status">
          {playing === undefined
            ? '点按贴纸，试听对应的动作。'
            : '正在试听 · ' + auditions[playing]!.title + '，再点一次停止。'}
        </small>
      </section>
      <section className="jl-songs">
        {volume(true)}
        <div className="jl-track">
          <img src={images['tape-rose']} alt="" />
          <strong title={audio.name}>{audio.name || '还没有背景音乐'}</strong>
          <small>
            {audio.name
              ? (audio.custom ? '本机自选' : '随包默认') + ' · 开启后循环播放'
              : 'MP3 / WAV / OGG · 最大 64 MB'}
          </small>
          <input
            type="file"
            id="journeyMusic"
            ref={input}
            hidden
            accept=".mp3,.wav,.ogg"
            onChange={(e) => {
              const file = e.currentTarget.files?.[0];
              e.currentTarget.value = '';
              if (file) void audio.choose(file);
            }}
          />
          <div>
            <button
              className="jl-yellow"
              disabled={audio.pending}
              onClick={() => input.current?.click()}
            >
              {audio.pending ? '读取中…' : audio.name ? '更换音乐' : '从本机选择音乐'}
            </button>
            {audio.custom && (
              <button
                className="jl-link"
                disabled={audio.pending}
                onClick={() => void audio.choose()}
              >
                {audio.hasDefault ? '恢复默认' : '移除'}
              </button>
            )}
          </div>
          {audio.error && <small role="alert">{audio.error}</small>}
        </div>
        <small>开关和音量与游戏中心共用。选曲仅用于算力之旅。</small>
      </section>
    </div>
  );
}
