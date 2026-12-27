import { ScrapbookIcon } from '../../components/scrapbook-icon';
import { useEffect, useRef, useState } from 'react';
import { FileAudio, Play, Pause, Square, RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { SpeechChannelView } from '../../../../shared/contracts/speech-channels';
import { speechErrorCode } from '../../../../shared/contracts/speech-error';
import { useSpeech, useSpeechPlayback } from '../speech/speech-context';
import { speechFeedback } from '../speech/speech-feedback';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
export function SpeechChannelTools({
  channel,
  profileId,
  canAct,
  canPreview,
  onVoice,
  onModels,
}: {
  channel: SpeechChannelView;
  profileId?: string;
  canAct: boolean;
  canPreview: boolean;
  onVoice: (voice: string) => void;
  onModels: (models: { value: string; label: string }[]) => void;
}) {
  const { t } = useTranslation('shell');
  const { api } = useSpeech();
  const { state, playback } = useSpeechPlayback();
  const [text, setText] = useState<string>(t('speech.testText')),
    [pending, setPending] = useState(false),
    [error, setError] = useState('');
  const [file, setFile] = useState<{ fileId: string; name: string } | null>(null),
    [voice, setVoice] = useState(''),
    [result, setResult] = useState('');
  const alive = useRef(false);
  const activeReads = useRef(new Set<string>());
  useEffect(() => {
    alive.current = true;
    const requests = activeReads.current;
    return () => {
      alive.current = false;
      for (const id of requests) void api.cancelSpeech(id).catch(() => {});
      requests.clear();
    };
  }, [api]);
  const caps = channel.descriptor.capabilities;
  const run = async (action: () => Promise<void>) => {
    setPending(true);
    setError('');
    try {
      await action();
    } catch (e) {
      if (alive.current) setError(speechErrorCode(e));
    } finally {
      if (alive.current) setPending(false);
    }
  };
  const active =
    state.target === 'preview' && ['playing', 'paused', 'synthesizing'].includes(state.status);
  return (
    <>
      {caps.listModels && (
        <div className="speech-save-row">
          <Button
            type="button"
            variant="outline"
            disabled={!canAct || pending}
            onClick={() =>
              void run(async () => {
                const requestId = crypto.randomUUID();
                activeReads.current.add(requestId);
                try {
                  const value = await api.speechChannelAction({
                    requestId,
                    providerId: channel.descriptor.id,
                    revision: channel.configuration.revision,
                    name: 'listModels',
                    input: null,
                  });
                  if (alive.current) onModels(value as { value: string; label: string }[]);
                } finally {
                  activeReads.current.delete(requestId);
                }
              })
            }
          >
            <ScrapbookIcon name="retry-reply" fallback={RefreshCw} />
            {t('speechPlugins.refreshModels')}
          </Button>
        </div>
      )}
      <h2 className="settings-preference-heading speech-section-heading">{t('speech.preview')}</h2>
      <div className="settings-preference-group speech-preview">
        <label htmlFor="speech-test-text">{t('speech.previewText')}</label>
        <Input
          id="speech-test-text"
          maxLength={500}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <div className="search-settings-actions">
          <Button
            type="button"
            variant="outline"
            disabled={(!canPreview || pending || !text.trim()) && !active}
            onClick={() => void playback.toggle({ text, ...(profileId ? { profileId } : {}) })}
          >
            {active ? (
              state.status === 'playing' ? (
                <ScrapbookIcon name="pause" fallback={Pause} />
              ) : state.status === 'paused' ? (
                <ScrapbookIcon name="play" fallback={Play} />
              ) : (
                <ScrapbookIcon name="stop-reply" fallback={Square} />
              )
            ) : (
              <ScrapbookIcon name="play" fallback={Play} />
            )}
            {t(
              active
                ? state.status === 'playing'
                  ? 'speech.pause'
                  : state.status === 'paused'
                    ? 'speech.resume'
                    : 'speech.stop'
                : 'speech.preview',
            )}
          </Button>
          {active && (
            <Button type="button" variant="ghost" onClick={() => void playback.stop()}>
              {t('speech.stop')}
            </Button>
          )}
          <p className="search-setting-note">{t('speech.previewDescription')}</p>
        </div>
      </div>
      {caps.uploadReference && caps.cloneVoice && (
        <>
          <h2 className="settings-preference-heading speech-section-heading">
            {t('speech.clone')}
          </h2>
          <div className="settings-preference-group speech-preview">
            <p className="search-setting-note">{t('speech.cloneDescription')}</p>
            <div className="search-settings-actions">
              <Button
                type="button"
                variant="outline"
                disabled={!canAct || pending}
                onClick={() =>
                  void run(async () => {
                    const value = await api.uploadSpeechAudio({
                      providerId: channel.descriptor.id,
                      revision: channel.configuration.revision,
                    });
                    if (value && alive.current) {
                      setFile(value);
                      setResult('');
                    }
                  })
                }
              >
                <FileAudio />
                {t('speech.upload')}
              </Button>
              <span className="search-setting-note">{file?.name}</span>
            </div>
            <label htmlFor="speech-clone-id">{t('speech.cloneId')}</label>
            <Input
              id="speech-clone-id"
              maxLength={256}
              value={voice}
              onChange={(e) => setVoice(e.target.value)}
            />
            <p className="search-setting-note">{t('speech.cloneIdDescription')}</p>
            <Button
              type="button"
              variant="outline"
              disabled={!canAct || pending || !file || !voice.trim() || !text.trim()}
              onClick={() =>
                void run(async () => {
                  const value = (await api.speechChannelAction({
                    requestId: crypto.randomUUID(),
                    providerId: channel.descriptor.id,
                    revision: channel.configuration.revision,
                    name: 'cloneVoice',
                    input: { fileId: file!.fileId, voiceId: voice, text },
                  })) as { voiceId: string };
                  if (!alive.current) return;
                  onVoice(value.voiceId);
                  setResult(value.voiceId);
                })
              }
            >
              {t('speech.clone')}
            </Button>
            {result && <p role="status">{t('speech.cloneResult', { voiceId: result })}</p>}
          </div>
        </>
      )}
      {(error || (state.target === 'preview' && state.status === 'error')) && (
        <p role="alert" className="search-settings-feedback" data-error="true">
          {speechFeedback(t, error || state.error || '')}
        </p>
      )}
    </>
  );
}
