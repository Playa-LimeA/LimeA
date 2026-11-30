import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { SpeechChannelsView } from '../../../../shared/contracts/speech-channels';
import { speechErrorCode } from '../../../../shared/contracts/speech-error';
import { Select } from '../../components/ui/select';
import { useSpeech } from '../speech/speech-context';
import { speechFeedback } from '../speech/speech-feedback';

/** 角色的朗读音色绑定：选中即保存到本机，失败时恢复为已保存的绑定。 */
export function CharacterSpeechBinding({ characterId }: { characterId: string }) {
  const { t } = useTranslation('shell');
  const { api, refresh } = useSpeech();
  const [view, setView] = useState<SpeechChannelsView | null>(null);
  const [selected, setSelected] = useState('none');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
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
  const bind = (next: string) => {
    if (!view) return;
    const previous = view.characterBindings[characterId] ?? 'none';
    setSelected(next);
    setSaved(false);
    setError('');
    if (next === previous) return;
    setPending(true);
    void api
      .speechProfileCommand({
        type: 'bind',
        expectedRevision: view.revision,
        characterId,
        profileId: next === 'none' ? null : next,
      })
      .then(async (value) => {
        revision.current = value.revision;
        setView(value);
        setSelected(value.characterBindings[characterId] ?? 'none');
        setSaved(true);
        await refresh();
      })
      .catch((cause: unknown) => {
        setSelected(previous);
        setError(speechErrorCode(cause));
      })
      .finally(() => setPending(false));
  };
  return (
    <section
      className="character-profile-section character-speech-binding"
      aria-label={t('speechProfiles.binding')}
    >
      <div className="character-profile-section-heading">
        <h3>{t('speechProfiles.binding')}</h3>
        {saved && (
          <span role="status" className="character-profile-saved">
            {t('speechProfiles.bindingSaved')}
          </span>
        )}
      </div>
      <p>{t('speechProfiles.bindingNote')}</p>
      <div
        className="character-speech-select"
        onFocusCapture={() => {
          if (!pending)
            void api
              .getSpeechChannels()
              .then((value) => {
                if (value.revision < revision.current) return;
                revision.current = value.revision;
                setView(value);
                setSelected(value.characterBindings[characterId] ?? 'none');
              })
              .catch(() => {});
        }}
      >
        <Select
          aria-label={t('speechProfiles.binding')}
          value={selected}
          disabled={pending || !view}
          onValueChange={bind}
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
      </div>
      {error && (
        <p role="alert" className="character-library-error">
          {speechFeedback(t, error)}
        </p>
      )}
    </section>
  );
}
