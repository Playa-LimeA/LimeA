import { ScrapbookIcon } from '../../components/scrapbook-icon';
import { Pause, Play, Square, Volume2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useSpeech, useSpeechPlayback } from './speech-context';
import { speechFeedback } from './speech-feedback';
export function SpeechButton({
  text,
  sessionId,
  messageId,
}: {
  text: string;
  sessionId: string;
  messageId: string;
}) {
  const { t } = useTranslation('shell');
  const { settings } = useSpeech();
  const { state, playback } = useSpeechPlayback();
  if (!settings?.enabled) return null;
  const status = state.target === messageId ? state.status : 'idle';
  const label = t(
    status === 'playing'
      ? 'speech.pause'
      : status === 'paused'
        ? 'speech.resume'
        : status === 'synthesizing'
          ? 'speech.stop'
          : 'speech.read',
  );
  return (
    <>
      <button
        className="chat-message-copy"
        type="button"
        aria-label={label}
        title={status === 'error' ? speechFeedback(t, state.error ?? '') : label}
        data-speech-state={status}
        onClick={() => void playback.toggle({ text, sessionId, messageId })}
      >
        {status === 'playing' ? (
          <ScrapbookIcon
            name="pause"
            fallback={Pause}
            className="size-icon-sm"
            aria-hidden="true"
          />
        ) : status === 'paused' ? (
          <ScrapbookIcon name="play" fallback={Play} className="size-icon-sm" aria-hidden="true" />
        ) : status === 'synthesizing' ? (
          <ScrapbookIcon
            name="stop-reply"
            fallback={Square}
            className="size-icon-sm"
            aria-hidden="true"
          />
        ) : (
          <ScrapbookIcon
            name="speech-synthesis"
            fallback={Volume2}
            className="size-icon-sm"
            aria-hidden="true"
          />
        )}
      </button>
      {status === 'error' && (
        <span role="status" className="search-setting-note">
          {speechFeedback(t, state.error ?? '')}
        </span>
      )}
    </>
  );
}
