import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createStore, del, get, set } from 'idb-keyval';
import { createGameAudio, type GameAudio } from '../../audio/game-audio';
import { useGameAudioSettings } from '../../audio/audio-context';
import { createCuePlayer, cueGain, type Sample } from './journey-cues';
import fan from '../../../../assets/game-center/compute-journey/sfx/fan.ogg?inline';
import flip from '../../../../assets/game-center/compute-journey/sfx/flip.ogg?inline';
import stamp from '../../../../assets/game-center/compute-journey/sfx/stamp.ogg?inline';
import close from '../../../../assets/game-center/compute-journey/sfx/close.ogg?inline';
import pawnA from '../../../../assets/game-center/compute-journey/sfx/pawn-a.ogg?inline';
import pawnB from '../../../../assets/game-center/compute-journey/sfx/pawn-b.ogg?inline';
import key from '../../../../assets/game-center/compute-journey/sfx/key.ogg?inline';
import base from '../../../../assets/game-center/compute-journey/sfx/base.ogg?inline';
import snap from '../../../../assets/game-center/compute-journey/sfx/snap.ogg?inline';
import lock from '../../../../assets/game-center/compute-journey/sfx/lock.ogg?inline';
import page from '../../../../assets/game-center/compute-journey/sfx/page.ogg?inline';
import slide from '../../../../assets/game-center/compute-journey/sfx/slide.ogg?inline';
import tap from '../../../../assets/game-center/compute-journey/sfx/tap.ogg?inline';
import tokens from '../../../../assets/game-center/compute-journey/sfx/tokens.ogg?inline';
import pick from '../../../../assets/game-center/compute-journey/sfx/pick.ogg?inline';
import bonus from '../../../../assets/game-center/compute-journey/sfx/bonus.ogg?inline';
import turn from '../../../../assets/game-center/compute-journey/sfx/turn.ogg?inline';
import power from '../../../../assets/game-center/compute-journey/sfx/power.ogg?inline';
import loss from '../../../../assets/game-center/compute-journey/sfx/loss.ogg?inline';
import wave from '../../../../assets/game-center/compute-journey/sfx/wave.ogg?inline';
import ready from '../../../../assets/game-center/compute-journey/sfx/ready.ogg?inline';

const sounds: Record<Sample, string> = {
  fan,
  flip,
  stamp,
  close,
  pawnA,
  pawnB,
  key,
  base,
  snap,
  lock,
  page,
  slide,
  tap,
  tokens,
  pick,
  bonus,
  turn,
  power,
  loss,
  wave,
  ready,
};
const musicStore = createStore('limea-compute-journey-audio', 'music');

// Decode a playable frame before replacing the installed track. No path,
// music bytes or object URL are sent to a model or saved in a match.
function playable(file: File, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const probe = new Audio();
    const url = URL.createObjectURL(file);
    const timer = window.setTimeout(fail, 10000);
    function finish(ok: boolean) {
      window.clearTimeout(timer);
      signal.removeEventListener('abort', fail);
      probe.onerror = probe.onloadeddata = null;
      probe.removeAttribute('src');
      probe.load();
      URL.revokeObjectURL(url);
      if (ok) resolve();
      else reject(new Error('不能播放这个文件，请换一首 MP3、WAV 或 OGG。'));
    }
    function fail() {
      finish(false);
    }
    signal.addEventListener('abort', fail, { once: true });
    probe.onerror = fail;
    probe.onloadeddata = () => finish(Number.isFinite(probe.duration) && probe.duration > 0);
    probe.preload = 'auto';
    probe.src = url;
  });
}

export function useJourneyAudio(active: boolean, defaultMusic?: File) {
  const { settings, setSettings } = useGameAudioSettings();
  const latest = useRef(settings);
  latest.current = settings;
  const engine = useRef<GameAudio<Sample> | null>(null);
  const play = useMemo(() => createCuePlayer((key) => engine.current?.play(key)), []);
  // Wait for the personal library before starting the pack track. A pending
  // replacement must keep the currently playing track until the write succeeds.
  const [custom, setCustom] = useState<File | null>();
  const track = custom === undefined ? undefined : (custom ?? defaultMusic);
  const [pending, setPending] = useState(true);
  const [error, setError] = useState('');
  const task = useRef<AbortController | null>(null);
  useEffect(() => {
    const job = new AbortController();
    task.current = job;
    void get<File>('track', musicStore)
      .then((file) => {
        if (!job.signal.aborted) setCustom(file instanceof File ? file : null);
      })
      .catch(() => {
        if (!job.signal.aborted) {
          setCustom(null);
          setError('无法读取本机音乐。');
        }
      })
      .finally(() => {
        if (!job.signal.aborted) setPending(false);
      });
    return () => job.abort();
  }, []);

  useLayoutEffect(() => {
    if (!active) return;
    const url = track ? URL.createObjectURL(track) : null;
    const audio = createGameAudio<Sample>({
      sfx: sounds,
      sfxGain: cueGain,
      music: url ? { journey: url } : {},
      settings: latest.current,
    });
    engine.current = audio;
    if (url) audio.music('journey');
    return () => {
      engine.current = null;
      audio.dispose();
      if (url) URL.revokeObjectURL(url);
    };
  }, [active, track]);
  useLayoutEffect(() => engine.current?.apply(settings), [settings]);
  const soundEnabled = useCallback(
    (toggle = false) => {
      const current = latest.current;
      const on = current.sfx && current.sfxVolume > 0;
      if (!toggle) return on;
      const next = { ...current, sfx: !on, sfxVolume: current.sfxVolume || 0.7 };
      latest.current = next;
      engine.current?.apply(next);
      setSettings(next);
      if (!on) play('pick');
      return !on;
    },
    [play, setSettings],
  );

  async function choose(file?: File) {
    const signal = task.current?.signal;
    if (pending || !signal || signal.aborted) return;
    setPending(true);
    setError('');
    try {
      if (file) {
        if (
          !/\.(mp3|wav|ogg)$/i.test(file.name) ||
          file.size === 0 ||
          file.size > 64 * 1024 * 1024
        ) {
          setError('请选择 64 MB 以内的 MP3、WAV 或 OGG 文件。');
          return;
        }
        try {
          await playable(file, signal);
        } catch (cause) {
          if (!signal.aborted) setError((cause as Error).message);
          return;
        }
        if (signal.aborted) return;
        await set('track', file, musicStore);
      } else await del('track', musicStore);
      if (!signal.aborted) setCustom(file ?? null);
    } catch {
      if (!signal.aborted) setError('本机音乐未能更新，原设置已保留。');
    } finally {
      if (!signal.aborted) setPending(false);
    }
  }
  return {
    play,
    soundEnabled,
    name: track?.name,
    custom: Boolean(custom),
    hasDefault: Boolean(defaultMusic),
    choose,
    pending,
    error,
  };
}

export type JourneyAudio = ReturnType<typeof useJourneyAudio>;
