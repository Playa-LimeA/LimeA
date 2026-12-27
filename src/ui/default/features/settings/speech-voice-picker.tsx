import { ScrapbookIcon } from '../../components/scrapbook-icon';
import { useEffect, useRef, useState } from 'react';
import { Check, ListMusic, RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { SpeechVoice, SpeechVoiceCatalog } from '../../../../shared/contracts/speech-voices';
import { speechErrorCode } from '../../../../shared/contracts/speech-error';
import { Button } from '../../components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '../../components/ui/dialog';
import { Input } from '../../components/ui/input';
import { Select } from '../../components/ui/select';
import { useSpeech } from '../speech/speech-context';
import { speechFeedback } from '../speech/speech-feedback';

export function SpeechVoicePicker({
  value,
  providerId,
  revision,
  canRefresh,
  disabled,
  onSelect,
}: {
  value: string;
  providerId?: string;
  revision: number;
  canRefresh: boolean;
  disabled: boolean;
  onSelect: (voiceId: string) => void;
}) {
  const { t, i18n } = useTranslation('shell');
  const { api } = useSpeech();
  const [open, setOpen] = useState(false);
  const [catalog, setCatalog] = useState<SpeechVoiceCatalog | null>(null);
  const [search, setSearch] = useState('');
  const [visibleLimit, setVisibleLimit] = useState(100);
  const [kind, setKind] = useState<'all' | SpeechVoice['kind']>('all');
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const requestId = useRef<string | undefined>(undefined);
  const generation = useRef({ value: 0 });
  useEffect(() => {
    if (!open) return;
    const record = generation.current;
    const epoch = ++record.value;
    setLoading(true);
    setCatalog(null);
    setError('');
    setRefreshing(false);
    void api
      .getSpeechVoices()
      .then((data) => {
        if (epoch === record.value) setCatalog(data);
      })
      .catch((e: unknown) => {
        if (epoch === record.value) setError(speechErrorCode(e));
      })
      .finally(() => {
        if (epoch === record.value) setLoading(false);
      });
    return () => {
      record.value++;
      if (requestId.current) void api.cancelSpeech(requestId.current).catch(() => {});
      requestId.current = undefined;
    };
  }, [api, open, revision, providerId]);
  async function refresh() {
    const epoch = generation.current.value;
    setRefreshing(true);
    setError('');
    try {
      requestId.current = crypto.randomUUID();
      const data = await api.refreshSpeechVoices(requestId.current);
      if (epoch === generation.current.value) setCatalog(data);
    } catch (e) {
      if (epoch === generation.current.value) setError(speechErrorCode(e));
    } finally {
      if (epoch === generation.current.value) {
        setRefreshing(false);
        requestId.current = undefined;
      }
    }
  }
  const query = search.trim().toLocaleLowerCase();
  const filtered = (catalog?.voices ?? []).filter(
    (voice) =>
      (kind === 'all' || voice.kind === kind) &&
      (!query ||
        [voice.name, voice.voiceId, ...voice.description].some((text) =>
          text.toLocaleLowerCase().includes(query),
        )),
  );
  const shown = filtered.slice(0, visibleLimit);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          type="button"
          variant="outline"
          disabled={disabled}
          onClick={() => {
            setCatalog(null);
            setSearch('');
            setVisibleLimit(100);
            setKind('all');
          }}
        >
          <ListMusic aria-hidden="true" />
          {t('speech.voiceList')}
        </Button>
      </DialogTrigger>
      <DialogContent className="speech-voice-dialog">
        <DialogHeader>
          <DialogTitle>{t('speech.voiceListTitle')}</DialogTitle>
          <DialogDescription>
            {t(
              providerId === 'limea.minimax'
                ? 'speech.voiceListDescription'
                : 'speechPlugins.voiceDescription',
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="speech-voice-toolbar">
          <Input
            aria-label={t('speech.voiceSearch')}
            placeholder={t('speech.voiceSearch')}
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setVisibleLimit(100);
            }}
          />
          <Select
            aria-label={t('speech.voiceKind')}
            value={kind}
            onValueChange={(next) => {
              setKind(next);
              setVisibleLimit(100);
            }}
            options={[
              { value: 'all', label: t('speech.voicesAll') },
              { value: 'system', label: t('speech.voicesSystem') },
              { value: 'cloned', label: t('speech.voicesCloned') },
              { value: 'generated', label: t('speech.voicesGenerated') },
              { value: 'other', label: t('speechPlugins.otherVoices') },
            ]}
          />
          <Button
            type="button"
            variant="outline"
            disabled={!canRefresh || loading || refreshing}
            onClick={() => void refresh()}
          >
            <ScrapbookIcon name="retry-reply" fallback={RefreshCw} />
            {t(refreshing ? 'speech.voicesRefreshing' : 'speech.voicesRefresh')}
          </Button>
        </div>
        <p className="search-setting-note" role="status">
          {loading
            ? t('speech.voicesLoading')
            : catalog?.refreshedAt
              ? t('speech.voicesUpdated', {
                  count: catalog.voices.length,
                  time: new Intl.DateTimeFormat(i18n.resolvedLanguage ?? i18n.language, {
                    dateStyle: 'short',
                    timeStyle: 'short',
                  }).format(catalog.refreshedAt),
                })
              : t('speech.voicesNotLoaded')}
        </p>
        {!canRefresh && <p className="search-setting-note">{t('speech.voicesSaveKey')}</p>}
        {error && (
          <p className="search-settings-feedback" data-error="true" role="alert">
            {speechFeedback(t, error)}
          </p>
        )}
        <div className="speech-voice-results">
          {shown.length ? (
            <ul className="speech-voice-list">
              {shown.map((voice) => (
                <li key={voice.voiceId}>
                  <button
                    type="button"
                    className="speech-voice-option"
                    aria-label={t('speech.voiceChoose', { name: voice.name })}
                    aria-pressed={value === voice.voiceId}
                    onClick={() => {
                      onSelect(voice.voiceId);
                      setOpen(false);
                    }}
                  >
                    <span className="speech-voice-info">
                      <span className="speech-voice-name">
                        {voice.name}
                        <small>
                          {t(
                            voice.kind === 'system'
                              ? 'speech.voicesSystem'
                              : voice.kind === 'cloned'
                                ? 'speech.voicesCloned'
                                : voice.kind === 'generated'
                                  ? 'speech.voicesGenerated'
                                  : 'speechPlugins.otherVoices',
                          )}
                        </small>
                      </span>
                      <span className="speech-voice-id">{voice.voiceId}</span>
                      {voice.description.length > 0 && (
                        <span className="speech-voice-description">
                          {voice.description.join(' ')}
                        </span>
                      )}
                    </span>
                    {value === voice.voiceId && (
                      <Check className="size-icon-md" aria-hidden="true" />
                    )}
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            !loading && (
              <p className="speech-voice-empty">
                {t(catalog?.refreshedAt ? 'speech.voicesEmpty' : 'speech.voicesNotLoaded')}
              </p>
            )
          )}
          {shown.length < filtered.length && (
            <div className="speech-voice-more">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setVisibleLimit((limit) => limit + 100)}
              >
                {t('speech.voicesMore', { count: Math.min(100, filtered.length - shown.length) })}
              </Button>
            </div>
          )}
        </div>
        <p className="search-setting-note">
          {t('speech.voicesShowing', { shown: shown.length, count: filtered.length })}{' '}
          {t('speech.voicesSelectNote')}
        </p>
      </DialogContent>
    </Dialog>
  );
}
