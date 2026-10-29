import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { SpeechChannelsView } from '../../../../shared/contracts/speech-channels';
import { speechErrorCode } from '../../../../shared/contracts/speech-error';
import { Button } from '../../components/ui/button';
import { Select } from '../../components/ui/select';
import { useSpeech } from '../speech/speech-context';
import { speechFeedback } from '../speech/speech-feedback';

export function CharacterSpeechBinding({ characterId }: { characterId: string }) {
  const { t } = useTranslation('shell');
  const { api, refresh } = useSpeech();
  const [view, setView] = useState<SpeechChannelsView | null>(null);
  const [selected, setSelected] = useState('none');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const edited = useRef(false);
  const revision = useRef(-1);
  useEffect(() => {
    let alive = true;
    void api
      .getSpeechChannels()
      .then((value) => {
        if (alive && value.revision >= revision.current) {
          revision.current = value.revision;
          setView(value);
          setSelected(value.characterBindings[characterId] ?? 'none');
        }
      })
      .catch((cause: unknown) => {
        if (alive) setError(speechErrorCode(cause));
      });
    return () => {
      alive = false;
    };
  }, [api, characterId]);
  return (
    <section className="character-speech-binding" aria-label={t('speechProfiles.binding')}>
      <strong>{t('speechProfiles.binding')}</strong>
      <p className="character-document-help">{t('speechProfiles.bindingNote')}</p>
      <div
        className="character-library-actions"
        onFocusCapture={() => {
          if (!pending)
            void api
              .getSpeechChannels()
              .then((value) => {
                if (value.revision < revision.current) return;
                revision.current = value.revision;
                setView(value);
                if (!edited.current) setSelected(value.characterBindings[characterId] ?? 'none');
              })
              .catch(() => {});
        }}
      >
        <Select
          aria-label={t('speechProfiles.binding')}
          value={selected}
          disabled={pending || !view}
          onValueChange={(value) => {
            edited.current = true;
            setSelected(value);
            setSaved(false);
          }}
          options={[
            { value: 'none', label: t('speechProfiles.none') },
            ...(view?.profiles ?? []).map((profile) => ({
              value: profile.profileId,
              label: profile.name,
            })),
            ...(selected !== 'none' &&
            !view?.profiles.some((profile) => profile.profileId === selected)
              ? [{ value: selected, label: t('speechProfiles.missing') }]
              : []),
          ]}
        />
        <Button
          variant="outline"
          disabled={
            pending || !view || selected === (view.characterBindings[characterId] ?? 'none')
          }
          onClick={() => {
            if (!view) return;
            setPending(true);
            setError('');
            void api
              .speechProfileCommand({
                type: 'bind',
                expectedRevision: view.revision,
                characterId,
                profileId: selected === 'none' ? null : selected,
              })
              .then(async (value) => {
                revision.current = value.revision;
                edited.current = false;
                setView(value);
                setSaved(true);
                await refresh();
              })
              .catch((cause: unknown) => setError(speechErrorCode(cause)))
              .finally(() => setPending(false));
          }}
        >
          {t('speechProfiles.saveBinding')}
        </Button>
      </div>
      {saved && <p role="status">{t('speechProfiles.bindingSaved')}</p>}
      {error && <p role="alert">{speechFeedback(t, error)}</p>}
    </section>
  );
}
