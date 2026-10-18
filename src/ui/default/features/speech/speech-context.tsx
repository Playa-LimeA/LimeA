import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import type { SpeechApi, SpeechSettingsView } from '../../../../shared/contracts/speech';
import { createSpeechPlayback } from './speech-playback';
interface SpeechContextValue {
  api: SpeechApi;
  playback: ReturnType<typeof createSpeechPlayback>;
  settings: SpeechSettingsView | null;
  refresh: () => Promise<void>;
}
const SpeechContext = createContext<SpeechContextValue | null>(null);
export function SpeechProvider({ api, children }: { api: SpeechApi; children: ReactNode }) {
  const playback = useMemo(() => createSpeechPlayback(api), [api]);
  const [settings, setSettings] = useState<SpeechSettingsView | null>(null);
  useEffect(() => {
    playback.connect();
    let active = true;
    void api
      .getSpeechSettings()
      .then((value) => {
        if (active) setSettings(value);
      })
      .catch(() => {});
    return () => {
      active = false;
      void playback.dispose();
    };
  }, [api, playback]);
  return (
    <SpeechContext.Provider
      value={{
        api,
        playback,
        settings,
        refresh: async () => setSettings(await api.getSpeechSettings()),
      }}
    >
      {children}
    </SpeechContext.Provider>
  );
}
export function useSpeech() {
  const value = useContext(SpeechContext);
  if (!value) throw new Error('Speech provider missing');
  return value;
}
export function useSpeechPlayback() {
  const { playback } = useSpeech();
  const state = useSyncExternalStore(
    playback.subscribe,
    playback.getSnapshot,
    playback.getSnapshot,
  );
  return { playback, state };
}
