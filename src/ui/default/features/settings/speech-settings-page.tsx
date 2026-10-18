import { useEffect, useState } from 'react';
import {
  Check,
  Eye,
  EyeOff,
  FileAudio,
  Headphones,
  Pause,
  Play,
  Square,
  Volume2,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  DEFAULT_SPEECH_CONFIG,
  type SpeechConfig,
  type SpeechSettingsView,
} from '../../../../shared/contracts/speech';
import { speechErrorCode } from '../../../../shared/contracts/speech-error';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Select } from '../../components/ui/select';
import { Switch } from '../../components/ui/switch';
import { ModelVendorIcon } from '../../components/model-vendor-icon';
import { useSpeech, useSpeechPlayback } from '../speech/speech-context';
import { speechFeedback } from '../speech/speech-feedback';
import { SpeechVoicePicker } from './speech-voice-picker';
export function SpeechSettingsPage() {
  const { t } = useTranslation('shell');
  const { api, refresh } = useSpeech();
  const { state: playbackState, playback } = useSpeechPlayback();
  const [saved, setSaved] = useState<SpeechSettingsView | null>(null);
  const [config, setConfig] = useState<SpeechConfig>({ ...DEFAULT_SPEECH_CONFIG });
  const [key, setKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [testText, setTestText] = useState<string>(t('speech.testText'));
  const [reference, setReference] = useState<{ fileId: string; name: string } | null>(null);
  const [cloneVoiceId, setCloneVoiceId] = useState('');
  const [cloneResult, setCloneResult] = useState('');
  useEffect(() => {
    let active = true;
    void api
      .getSpeechSettings()
      .then((value) => {
        if (active) {
          setSaved(value);
          setConfig(value);
        }
      })
      .catch((e: unknown) => {
        if (active) setError(speechErrorCode(e));
      });
    return () => {
      active = false;
    };
  }, [api]);
  const edit = <K extends keyof SpeechConfig>(name: K, value: SpeechConfig[K]) => {
    setConfig((old) => ({ ...old, [name]: value }));
    setMessage('');
    setError('');
  };
  async function save(clearKey = false) {
    if (!saved) return;
    setPending(true);
    setError('');
    setMessage('');
    try {
      // 公开视图的 revision/credentialConfigured 不传回配置对象。
      const clean = Object.fromEntries(
        Object.keys(DEFAULT_SPEECH_CONFIG).map((name) => [
          name,
          config[name as keyof SpeechConfig],
        ]),
      ) as SpeechConfig;
      const value = await api.saveSpeechSettings({
        ...clean,
        expectedRevision: saved.revision,
        ...(key.trim() && !clearKey ? { apiKey: key.trim() } : {}),
        ...(clearKey ? { clearKey: true } : {}),
      });
      setSaved(value);
      setConfig(value);
      setKey('');
      setMessage(t('speech.saved'));
      await refresh();
    } catch (e) {
      setError(speechErrorCode(e));
    } finally {
      setPending(false);
    }
  }
  async function upload() {
    setPending(true);
    setError('');
    try {
      const value = await api.uploadSpeechAudio();
      if (value) {
        setReference(value);
        setCloneResult('');
      }
    } catch (e) {
      setError(speechErrorCode(e));
    } finally {
      setPending(false);
    }
  }
  async function clone() {
    if (!reference) return;
    setPending(true);
    setError('');
    try {
      const value = await api.cloneSpeechVoice({
        requestId: crypto.randomUUID(),
        fileId: reference.fileId,
        voiceId: cloneVoiceId.trim(),
        text: testText.trim(),
      });
      setCloneResult(value.voiceId);
      edit('voiceId', value.voiceId);
      setMessage(t('speech.cloneSucceeded'));
    } catch (e) {
      setError(speechErrorCode(e));
    } finally {
      setPending(false);
    }
  }
  const changed =
    Boolean(key) ||
    (saved &&
      Object.keys(DEFAULT_SPEECH_CONFIG).some(
        (name) => config[name as keyof SpeechConfig] !== saved[name as keyof SpeechConfig],
      ));
  const previewing =
    playbackState.target === 'preview' &&
    ['playing', 'paused', 'synthesizing'].includes(playbackState.status);
  return (
    <section className="settings-page speech-settings-page">
      <div className="settings-page-content">
        <header className="settings-page-header">
          <h1>{t('settings.speechSynthesis')}</h1>
          <p>{t('speech.description')}</p>
        </header>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <section aria-labelledby="speech-playback-heading">
            <div className="settings-service-heading">
              <h2 className="settings-preference-heading" id="speech-playback-heading">
                <Volume2 className="size-icon-md" aria-hidden="true" />
                {t('speech.playbackTitle')}
              </h2>
              <p className="search-setting-note">{t('speech.playbackDescription')}</p>
            </div>
            <div className="settings-preference-group settings-service-group">
              <div className="command-setting-row">
                <div>
                  <h3 id="speech-enabled-label">{t('speech.enable')}</h3>
                  <p>{t('speech.enableDescription')}</p>
                </div>
                <Switch
                  aria-labelledby="speech-enabled-label"
                  checked={config.enabled}
                  disabled={pending || !saved}
                  onCheckedChange={(value) => edit('enabled', value)}
                />
              </div>
              {(['autoRead', 'streaming'] as const).map((name) => (
                <div className="command-setting-row" key={name}>
                  <div>
                    <h3 id={'speech-' + name + '-label'}>{t(`speech.${name}`)}</h3>
                    {name === 'autoRead' && <p>{t('speech.autoReadDescription')}</p>}
                  </div>
                  <Switch
                    aria-labelledby={'speech-' + name + '-label'}
                    checked={config[name]}
                    disabled={pending || !saved}
                    onCheckedChange={(value) => edit(name, value)}
                  />
                </div>
              ))}
              {(['speed', 'volume'] as const).map((name) => (
                <div className="command-setting-row" key={name}>
                  <div>
                    <h3 id={'speech-' + name + '-label'}>{t(`speech.${name}`)}</h3>
                  </div>
                  <Input
                    className="speech-number-input"
                    aria-labelledby={'speech-' + name + '-label'}
                    type="number"
                    min={name === 'speed' ? 0.5 : 0}
                    max={2}
                    step={0.1}
                    value={config[name]}
                    disabled={pending || !saved}
                    onChange={(event) => edit(name, Number(event.target.value))}
                  />
                </div>
              ))}
            </div>
          </section>
          <section className="speech-section" aria-labelledby="speech-engine-heading">
            <div className="settings-service-heading">
              <h2 className="settings-preference-heading" id="speech-engine-heading">
                <Headphones className="size-icon-md" aria-hidden="true" />
                {t('speech.engineTitle')}
              </h2>
              <p className="search-setting-note">{t('speech.engineDescription')}</p>
            </div>
            <div
              className="speech-engine-options"
              role="group"
              aria-labelledby="speech-engine-heading"
            >
              <Button
                className="speech-engine-card"
                type="button"
                variant="outline"
                aria-label="MiniMax"
                aria-pressed={config.enabled}
                aria-controls="speech-minimax-settings"
                disabled={pending || !saved}
                onClick={() => edit('enabled', true)}
              >
                <ModelVendorIcon vendorId="minimax" size="var(--ui-icon-lg)" />
                <span className="speech-engine-copy">
                  <span>MiniMax</span>
                  <small>{t('speech.cloudService')}</small>
                </span>
                {config.enabled && (
                  <Check className="speech-engine-check size-icon-sm" aria-hidden="true" />
                )}
              </Button>
            </div>
          </section>
          <section
            className="speech-section"
            id="speech-minimax-settings"
            aria-labelledby="speech-minimax-heading"
          >
            <div className="settings-service-heading">
              <h2 className="settings-preference-heading" id="speech-minimax-heading">
                <ModelVendorIcon vendorId="minimax" size="var(--ui-icon-md)" />
                {t('speech.minimaxTitle')}
              </h2>
              <p className="search-setting-note">{t('speech.minimaxDescription')}</p>
            </div>
            <div className="settings-preference-group settings-service-group">
              <div className="command-setting-row">
                <div>
                  <h3 id="speech-key-label">{t('speech.key')}</h3>
                  <p>
                    {t(
                      saved?.credentialConfigured
                        ? 'webSearch.keySaved'
                        : 'webSearch.keyDescription',
                    )}
                  </p>
                </div>
                <div className="speech-setting-controls">
                  <div className="settings-key-input">
                    <Input
                      id="speech-key"
                      aria-labelledby="speech-key-label"
                      autoComplete="new-password"
                      type={showKey ? 'text' : 'password'}
                      value={key}
                      disabled={pending || !saved}
                      onChange={(event) => setKey(event.target.value)}
                      placeholder={t(
                        saved?.credentialConfigured
                          ? 'webSearch.keySaved'
                          : 'webSearch.keyPlaceholder',
                      )}
                    />
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      type="button"
                      aria-label={t(showKey ? 'settings.hideKey' : 'settings.showKey')}
                      aria-pressed={showKey}
                      onClick={() => setShowKey(!showKey)}
                    >
                      {showKey ? <EyeOff /> : <Eye />}
                    </Button>
                  </div>
                  {saved?.credentialConfigured && (
                    <Button
                      variant="ghost"
                      type="button"
                      disabled={pending}
                      onClick={() => void save(true)}
                    >
                      {t('webSearch.clearKey')}
                    </Button>
                  )}
                </div>
              </div>
              <div className="command-setting-row">
                <div>
                  <h3 id="speech-voice-label">{t('speech.voice')}</h3>
                  <p>{t('speech.voiceDescription')}</p>
                </div>
                <div className="speech-voice-control">
                  <Input
                    id="speech-voice"
                    aria-labelledby="speech-voice-label"
                    value={config.voiceId}
                    onChange={(event) => edit('voiceId', event.target.value)}
                    disabled={pending || !saved}
                    autoComplete="off"
                  />
                  <SpeechVoicePicker
                    value={config.voiceId}
                    revision={saved?.revision ?? 0}
                    canRefresh={Boolean(saved?.credentialConfigured && !key.trim() && !pending)}
                    disabled={pending || !saved}
                    onSelect={(voiceId) => edit('voiceId', voiceId)}
                  />
                </div>
              </div>
              <div className="command-setting-row">
                <div>
                  <h3 id="speech-model-label">{t('speech.model')}</h3>
                </div>
                <Select
                  className="speech-setting-input"
                  aria-labelledby="speech-model-label"
                  value={config.model}
                  disabled={pending || !saved}
                  onValueChange={(value) => edit('model', value)}
                  options={[
                    { value: 'speech-2.8-turbo', label: 'Speech 2.8 Turbo' },
                    { value: 'speech-2.8-hd', label: 'Speech 2.8 HD' },
                  ]}
                />
              </div>
              <div className="command-setting-row">
                <div>
                  <h3 id="speech-pitch-label">{t('speech.pitch')}</h3>
                </div>
                <Input
                  className="speech-number-input"
                  aria-labelledby="speech-pitch-label"
                  type="number"
                  min={-12}
                  max={12}
                  step={1}
                  value={config.pitch}
                  disabled={pending || !saved}
                  onChange={(event) => edit('pitch', Number(event.target.value))}
                />
              </div>
              <div className="command-setting-row">
                <div>
                  <h3 id="speech-vocalEnhance-label">{t('speech.vocalEnhance')}</h3>
                </div>
                <Switch
                  aria-labelledby="speech-vocalEnhance-label"
                  checked={config.vocalEnhance}
                  disabled={pending || !saved}
                  onCheckedChange={(value) => edit('vocalEnhance', value)}
                />
              </div>
            </div>
            <div className="speech-save-row">
              <Button type="submit" disabled={pending || !saved}>
                {t('webSearch.save')}
              </Button>
              {message && (
                <p className="search-setting-note" role="status">
                  {message}
                </p>
              )}
            </div>
          </section>
        </form>
        <h2 className="settings-preference-heading speech-section-heading">
          {t('speech.preview')}
        </h2>
        <div className="settings-preference-group speech-preview">
          <label htmlFor="speech-test-text">{t('speech.previewText')}</label>
          <Input
            id="speech-test-text"
            maxLength={500}
            value={testText}
            onChange={(event) => setTestText(event.target.value)}
          />
          <div className="search-settings-actions">
            <Button
              type="button"
              variant="outline"
              disabled={
                !saved?.enabled ||
                !saved.credentialConfigured ||
                !saved.voiceId ||
                Boolean(changed) ||
                pending ||
                !testText.trim()
              }
              onClick={() => void playback.toggle({ text: testText })}
            >
              {previewing ? (
                playbackState.status === 'playing' ? (
                  <Pause />
                ) : playbackState.status === 'paused' ? (
                  <Play />
                ) : (
                  <Square />
                )
              ) : (
                <Play />
              )}
              {t(
                previewing
                  ? playbackState.status === 'playing'
                    ? 'speech.pause'
                    : playbackState.status === 'paused'
                      ? 'speech.resume'
                      : 'speech.stop'
                  : 'speech.preview',
              )}
            </Button>
            {previewing && (
              <Button type="button" variant="ghost" onClick={() => void playback.stop()}>
                {t('speech.stop')}
              </Button>
            )}
            <p className="search-setting-note">{t('speech.previewDescription')}</p>
          </div>
        </div>
        <h2 className="settings-preference-heading speech-section-heading">{t('speech.clone')}</h2>
        <div className="settings-preference-group speech-preview">
          <p className="search-setting-note">{t('speech.cloneDescription')}</p>
          <div className="search-settings-actions">
            <Button
              type="button"
              variant="outline"
              disabled={pending || !saved?.credentialConfigured || Boolean(key)}
              onClick={() => void upload()}
            >
              <FileAudio />
              {t('speech.upload')}
            </Button>
            <span className="search-setting-note">{reference?.name}</span>
          </div>
          <label htmlFor="speech-clone-id">{t('speech.cloneId')}</label>
          <Input
            id="speech-clone-id"
            maxLength={256}
            aria-describedby="speech-clone-id-help"
            value={cloneVoiceId}
            onChange={(event) => setCloneVoiceId(event.target.value)}
            placeholder="LimeVoice001"
          />
          <p id="speech-clone-id-help" className="search-setting-note">
            {t('speech.cloneIdDescription')}
          </p>
          <Button
            type="button"
            variant="outline"
            disabled={
              pending ||
              !reference ||
              !/^[A-Za-z][A-Za-z0-9_-]{6,254}[A-Za-z0-9]$/.test(cloneVoiceId) ||
              !testText.trim()
            }
            onClick={() => void clone()}
          >
            {t('speech.clone')}
          </Button>
          {cloneResult && (
            <p className="search-setting-note" role="status">
              {t('speech.cloneResult', { voiceId: cloneResult })}
            </p>
          )}
        </div>
        {error && (
          <p className="search-settings-feedback" data-error="true" role="alert">
            {speechFeedback(t, error)}
          </p>
        )}
        {playbackState.target === 'preview' && playbackState.status === 'error' && (
          <p className="search-settings-feedback" data-error="true" role="alert">
            {speechFeedback(t, playbackState.error ?? '')}
          </p>
        )}
      </div>
    </section>
  );
}
