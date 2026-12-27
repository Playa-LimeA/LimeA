import { ScrapbookIcon } from '../../components/scrapbook-icon';
import { useEffect, useRef, useState } from 'react';
import { Check, Headphones, Plus, Trash2, Volume2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { JsonValue } from '@limea/plugin-api';
import type {
  SpeechChannelsView,
  SpeechChannelView,
} from '../../../../shared/contracts/speech-channels';
import { MIMO_PROVIDER_ID, MIMO_REFERENCE_FIELD } from '../../../../shared/contracts/mimo-speech';
import { speechErrorCode, speechError } from '../../../../shared/contracts/speech-error';
import { SpeechPanel } from '../../../../plugins/renderer/speech-panel';
import { Button } from '../../components/ui/button';
import { Switch } from '../../components/ui/switch';
import { Input } from '../../components/ui/input';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '../../components/ui/dialog';
import { ModelVendorIcon } from '../../components/model-vendor-icon';
import { useSpeech } from '../speech/speech-context';
import { speechFeedback } from '../speech/speech-feedback';
import { SpeechChannelForm, speechLabelText } from './speech-channel-form';
import { SpeechChannelTools } from './speech-channel-tools';

function SpeechChannelIcon({ channel: c }: { channel: SpeechChannelView }) {
  const [failed, setFailed] = useState('');
  if (c.descriptor.id === 'limea.minimax')
    return <ModelVendorIcon vendorId="minimax" size="var(--ui-icon-lg)" />;
  if (c.descriptor.id === MIMO_PROVIDER_ID)
    return <ModelVendorIcon vendorId="xiaomi" size="var(--ui-icon-lg)" />;
  const url =
    c.descriptor.icon && c.resourceBase ? new URL(c.descriptor.icon, c.resourceBase).href : '';
  return url && url !== failed ? (
    <img className="size-icon-lg" src={url} alt="" onError={() => setFailed(url)} />
  ) : (
    <ScrapbookIcon
      name="speech-synthesis"
      fallback={Volume2}
      className="size-icon-lg"
      aria-hidden="true"
    />
  );
}
export function SpeechSettingsPage() {
  const { t, i18n } = useTranslation('shell');
  const { api, refresh, playback } = useSpeech();
  const [view, setView] = useState<SpeechChannelsView | null>(null),
    [selected, setSelected] = useState('');
  const [profileId, setProfileId] = useState<string>(() => crypto.randomUUID());
  const [profileName, setProfileName] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [draft, setDraft] = useState<Record<string, JsonValue>>({}),
    [secrets, setSecrets] = useState<Record<string, string | null>>({});
  const [preferences, setPreferences] = useState({
    enabled: false,
    autoRead: false,
    streaming: true,
  });
  const [pending, setPending] = useState(false),
    [choosingReference, setChoosingReference] = useState(false),
    [error, setError] = useState(''),
    [saved, setSaved] = useState(false),
    [fallback, setFallback] = useState(false);
  const [switchTo, setSwitchTo] = useState<string | null>(null),
    [models, setModels] = useState<{ value: string; label: string }[]>([]);
  const language = i18n.resolvedLanguage ?? i18n.language;
  const channel = view?.channels.find((c) => c.descriptor.id === selected);
  const editingMimo = selected === MIMO_PROVIDER_ID;
  const editGeneration = useRef(0);
  const apply = (value: SpeechChannelsView, preferred?: string) => {
    const profile =
      value.profiles.find((item) => item.profileId === preferred) ?? value.profiles[0];
    const providerId = profile?.providerId ?? value.selectedProviderId;
    const editorProfileId = profile?.profileId ?? crypto.randomUUID();
    editGeneration.current++;
    setView(value);
    setSelected(providerId);
    setProfileId(editorProfileId);
    setProfileName(profile?.name ?? '');
    setDeleting(false);
    setSaved(false);
    setDraft(
      structuredClone(
        profile?.options ??
          value.channels.find((c) => c.descriptor.id === providerId)?.configuration.options ??
          {},
      ),
    );
    setSecrets({});
    setPreferences({
      enabled: value.enabled,
      autoRead: value.autoRead,
      streaming: value.streaming,
    });
    setFallback(false);
    setModels([]);
  };
  useEffect(() => {
    let active = true;
    void api
      .getSpeechChannels()
      .then((value) => {
        if (active) apply(value);
      })
      .catch((e: unknown) => {
        if (active) setError(speechErrorCode(e));
      });
    return () => {
      active = false;
      editGeneration.current += 1;
    };
  }, [api]);
  const changed = Boolean(
    view &&
    channel &&
    (selected !==
      (view.profiles.find((item) => item.profileId === profileId)?.providerId ??
        view.selectedProviderId) ||
      profileName !== (view.profiles.find((item) => item.profileId === profileId)?.name ?? '') ||
      JSON.stringify(draft) !==
        JSON.stringify(
          view.profiles.find((item) => item.profileId === profileId)?.options ??
            channel.configuration.options,
        ) ||
      Object.keys(secrets).length ||
      (['enabled', 'autoRead', 'streaming'] as const).some((k) => preferences[k] !== view[k])),
  );
  const needsActivation = Boolean(
    view &&
    channel &&
    (selected !== view.selectedProviderId ||
      (!editingMimo && JSON.stringify(draft) !== JSON.stringify(channel.configuration.options))),
  );
  const select = (id: string) => {
    if (id.startsWith('profile:')) {
      void api
        .getSpeechChannels()
        .then((value) => apply(value, id.slice(8)))
        .catch((cause: unknown) => setError(speechErrorCode(cause)));
      return;
    }
    editGeneration.current++;
    setSelected(id);
    const mimoProfile =
      id === MIMO_PROVIDER_ID
        ? view?.profiles.find(
            (profile) => profile.profileId === profileId && profile.providerId === id,
          )
        : undefined;
    setDraft(
      structuredClone(
        mimoProfile?.options ??
          view?.channels.find((c) => c.descriptor.id === id)?.configuration.options ??
          {},
      ),
    );
    setSecrets({});
    setError('');
    setSaved(false);
    setFallback(false);
    setModels([]);
  };
  const save = async (): Promise<boolean> => {
    if (!view || !channel) return false;
    if (!profileName.trim() && !['missing', 'disabled', 'failed'].includes(channel.status)) {
      setError('speech-config-required');
      return false;
    }
    setPending(true);
    setError('');
    setSaved(false);
    try {
      const unavailable = ['missing', 'disabled', 'failed'].includes(channel.status);
      const value = unavailable
        ? await api.saveSpeechPreferences({ expectedRevision: view.revision, ...preferences })
        : await api.saveSpeechChannel({
            expectedRevision: view.revision,
            providerId: selected,
            ...preferences,
            options: draft,
            secrets,
            ...(profileName.trim() ? { profile: { profileId, name: profileName } } : {}),
          });
      apply(value, profileId);
      await refresh();
      setSaved(true);
      return true;
    } catch (e) {
      setError(speechErrorCode(e));
      return false;
    } finally {
      setPending(false);
    }
  };
  const edit = (key: string, value: JsonValue) => {
    setDraft((v) => ({ ...v, [key]: value }));
    setSaved(false);
  };
  const chooseFile = async (key: string) => {
    if (!view || !channel) return;
    const generation = editGeneration.current;
    if (editingMimo) {
      setChoosingReference(true);
      setError('');
    }
    try {
      const reference = await api.chooseSpeechFile(
        editingMimo
          ? { providerId: MIMO_PROVIDER_ID, profileId, expectedRevision: view.revision }
          : { providerId: selected, revision: channel.configuration.revision },
      );
      if (reference && editGeneration.current === generation) edit(key, reference);
    } catch (cause) {
      if (editGeneration.current === generation) setError(speechErrorCode(cause));
    } finally {
      if (editingMimo) setChoosingReference(false);
    }
  };
  const editSecret = (key: string, value: string | null) => {
    setSecrets((old) => {
      const next = { ...old };
      if (value === '') delete next[key];
      else next[key] = value;
      return next;
    });
    setSaved(false);
  };
  const canAct = Boolean(
    view &&
    channel &&
    selected === view.selectedProviderId &&
    JSON.stringify(draft) === JSON.stringify(channel.configuration.options) &&
    !Object.keys(secrets).length &&
    !pending &&
    !['missing', 'disabled', 'failed', 'invalid'].includes(channel.status),
  );
  const requireSaved = () => {
    if (!canAct) throw speechError('speech-settings-conflict');
  };
  return (
    <section className="settings-page speech-settings-page">
      <div className="settings-page-content">
        <header className="settings-page-header">
          <h1>{t('settings.speechSynthesis')}</h1>
          <p>{t('speech.settingsDescription')}</p>
        </header>
        {!view && !error && <p role="status">{t('speechPlugins.loading')}</p>}
        {view && (
          <>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void save();
              }}
            >
              <section aria-labelledby="speech-playback-heading">
                <div className="settings-service-heading">
                  <h2 className="settings-preference-heading" id="speech-playback-heading">
                    <ScrapbookIcon name="play" fallback={Volume2} />
                    {t('speech.playbackTitle')}
                  </h2>
                  <p className="search-setting-note">{t('speech.playbackDescription')}</p>
                </div>
                <div className="settings-preference-group settings-service-group">
                  {(['enabled', 'autoRead', 'streaming'] as const).map((key) => (
                    <div className="command-setting-row" key={key}>
                      <div>
                        <h3 id={'speech-' + key + '-label'}>
                          {t(key === 'enabled' ? 'speech.enable' : `speech.${key}`)}
                        </h3>
                        {key === 'enabled' && <p>{t('speech.enableDescription')}</p>}
                        {key === 'autoRead' && <p>{t('speech.autoReadDescription')}</p>}
                      </div>
                      <Switch
                        aria-labelledby={'speech-' + key + '-label'}
                        disabled={pending}
                        checked={preferences[key]}
                        onCheckedChange={(value) => {
                          setPreferences((v) => ({ ...v, [key]: value }));
                          setSaved(false);
                        }}
                      />
                    </div>
                  ))}
                </div>
              </section>
              <div className="speech-save-row">
                <Button
                  type="button"
                  disabled={
                    pending ||
                    !(['enabled', 'autoRead', 'streaming'] as const).some(
                      (key) => preferences[key] !== view[key],
                    )
                  }
                  onClick={() => {
                    setPending(true);
                    setError('');
                    void api
                      .saveSpeechPreferences({ expectedRevision: view.revision, ...preferences })
                      .then(async (value) => {
                        setView(value);
                        await refresh();
                      })
                      .catch((cause: unknown) => setError(speechErrorCode(cause)))
                      .finally(() => setPending(false));
                  }}
                >
                  {t('speechProfiles.globalSave')}
                </Button>
              </div>
              <section className="speech-section" aria-label={t('speechProfiles.title')}>
                <div className="speech-profiles-heading">
                  <div className="settings-service-heading">
                    <h2 className="settings-preference-heading">
                      <ScrapbookIcon name="voice-input" />
                      {t('speechProfiles.title')}
                    </h2>
                    <p className="search-setting-note">{t('speechProfiles.description')}</p>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={pending}
                    onClick={() => {
                      if (changed) {
                        setError('speech-settings-conflict');
                        return;
                      }
                      const nextProfileId = crypto.randomUUID();
                      setProfileId(nextProfileId);
                      editGeneration.current++;
                      setProfileName('');
                      setSecrets({});
                      setDraft(structuredClone(channel?.configuration.options ?? {}));
                      setSaved(false);
                      setDeleting(false);
                    }}
                  >
                    <Plus aria-hidden="true" className="size-icon-sm" />
                    {t('speechProfiles.create')}
                  </Button>
                </div>
                <div className="speech-engine-options">
                  {view.profiles.map((profile) => (
                    <Button
                      type="button"
                      key={profile.profileId}
                      className="speech-engine-card speech-profile-card"
                      variant="outline"
                      aria-pressed={profileId === profile.profileId}
                      disabled={pending}
                      onClick={() => {
                        if (changed) setSwitchTo(`profile:${profile.profileId}`);
                        else apply(view, profile.profileId);
                      }}
                    >
                      <span className="speech-engine-copy">
                        <span title={profile.name}>{profile.name}</span>
                        <small>
                          {String(
                            profile.options[
                              view.channels.find(
                                (item) => item.descriptor.id === profile.providerId,
                              )?.descriptor.modelField ?? 'model'
                            ] ??
                              (profile.providerId === MIMO_PROVIDER_ID
                                ? 'MiMo'
                                : profile.providerId),
                          )}
                        </small>
                        <small>
                          {String(
                            profile.options[
                              view.channels.find(
                                (item) => item.descriptor.id === profile.providerId,
                              )?.descriptor.voiceField ?? 'voiceId'
                            ] ?? '',
                          )}
                        </small>
                      </span>
                      {profileId === profile.profileId && (
                        <Check aria-hidden="true" className="speech-engine-check size-icon-sm" />
                      )}
                    </Button>
                  ))}
                </div>
                {!view.profiles.length && (
                  <p className="search-setting-note">{t('speechProfiles.empty')}</p>
                )}
                <div className="speech-profile-name">
                  <div className="speech-profile-editor-heading">
                    <label htmlFor="speech-profile-name">{t('speechProfiles.name')}</label>
                    {view.profiles.some((profile) => profile.profileId === profileId) && (
                      <Button
                        className="speech-profile-delete"
                        type="button"
                        variant="ghost"
                        size="xs"
                        disabled={pending || changed}
                        onClick={() => setDeleting(true)}
                      >
                        <ScrapbookIcon
                          name="delete-file"
                          fallback={Trash2}
                          className="size-icon-sm"
                        />
                        {t('speechProfiles.delete')}
                      </Button>
                    )}
                  </div>
                  <Input
                    id="speech-profile-name"
                    value={profileName}
                    maxLength={80}
                    disabled={pending}
                    onChange={(event) => {
                      setProfileName(event.target.value);
                      setSaved(false);
                    }}
                  />
                  {view.profiles.some((profile) => profile.profileId === profileId) && deleting && (
                    <div className="speech-profile-confirmation">
                      <p className="search-setting-note">{t('speechProfiles.deleteNote')}</p>
                      <div className="search-settings-actions">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={pending}
                          onClick={() => setDeleting(false)}
                        >
                          {t('speechPlugins.cancel')}
                        </Button>
                        <Button
                          type="button"
                          variant="destructive"
                          size="sm"
                          disabled={pending}
                          onClick={() => {
                            setPending(true);
                            void api
                              .speechProfileCommand({
                                type: 'delete',
                                expectedRevision: view.revision,
                                profileId,
                              })
                              .then((value) => apply(value))
                              .catch((cause: unknown) => setError(speechErrorCode(cause)))
                              .finally(() => setPending(false));
                          }}
                        >
                          {t('speechProfiles.confirmDelete')}
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              </section>
              <section className="speech-section" aria-labelledby="speech-engine-heading">
                <div className="settings-service-heading">
                  <h2 className="settings-preference-heading" id="speech-engine-heading">
                    <ScrapbookIcon name="speech-synthesis" fallback={Headphones} />
                    {t('speech.engineTitle')}
                  </h2>
                  <p className="search-setting-note">{t('speech.engineDescription')}</p>
                </div>
                <div
                  className="speech-engine-options"
                  role="group"
                  aria-labelledby="speech-engine-heading"
                >
                  {view.channels.map((c) => (
                    <Button
                      key={c.descriptor.id}
                      className="speech-engine-card"
                      type="button"
                      variant="outline"
                      aria-label={speechLabelText(c.descriptor.name, language)}
                      aria-pressed={selected === c.descriptor.id}
                      disabled={pending}
                      onClick={() => {
                        if (selected !== c.descriptor.id) {
                          if (changed) setSwitchTo(c.descriptor.id);
                          else select(c.descriptor.id);
                        }
                      }}
                    >
                      <SpeechChannelIcon channel={c} />
                      <span className="speech-engine-copy">
                        <span>{speechLabelText(c.descriptor.name, language)}</span>
                        <small>
                          {t(
                            c.descriptor.serviceType === 'cloud'
                              ? 'speech.cloudService'
                              : 'speechPlugins.localService',
                          )}{' '}
                          · {t(`speechPlugins.status.${c.status}`)}
                        </small>
                      </span>
                      {selected === c.descriptor.id && (
                        <Check aria-hidden="true" className="speech-engine-check size-icon-sm" />
                      )}
                    </Button>
                  ))}
                </div>
              </section>
              {channel && (
                <section className="speech-section" aria-labelledby="speech-channel-heading">
                  <div className="settings-service-heading">
                    <h2 className="settings-preference-heading" id="speech-channel-heading">
                      <ScrapbookIcon name="preferences" />
                      {speechLabelText(channel.descriptor.name, language)}{' '}
                      {t('speechPlugins.configuration')}
                    </h2>
                    {!editingMimo && (
                      <p className="search-setting-note">
                        {channel.pluginId === 'limea.builtin'
                          ? t('speech.minimaxDescription')
                          : `${channel.pluginId} · ${channel.version}`}
                      </p>
                    )}
                  </div>
                  {['missing', 'disabled', 'failed'].includes(channel.status) ? (
                    <div>
                      <p role="status">{t('speechPlugins.unavailable')}</p>
                      <Button
                        type="submit"
                        disabled={pending || !changed || selected !== view.selectedProviderId}
                      >
                        {t('webSearch.save')}
                      </Button>
                    </div>
                  ) : (
                    <>
                      {channel.descriptor.panel && !fallback ? (
                        <SpeechPanel
                          key={`${profileId}:${selected}`}
                          disabled={pending}
                          channel={channel}
                          language={language}
                          onOptions={(v) => {
                            setDraft((old) => ({ ...old, ...v }));
                            setSaved(false);
                          }}
                          onSecret={editSecret}
                          preview={async (text) => {
                            requireSaved();
                            if (!view.enabled || channel.status !== 'ready')
                              throw speechError('speech-config-required');
                            await playback.play({ text, profileId });
                          }}
                          stopPlayback={() => playback.stop()}
                          chooseFile={async () => {
                            requireSaved();
                            return api.chooseSpeechFile({
                              providerId: selected,
                              revision: channel.configuration.revision,
                            });
                          }}
                          action={async (name, input, signal, onProgress) => {
                            requireSaved();
                            const requestId = crypto.randomUUID();
                            const cancel = () => {
                              void api.cancelSpeech(requestId).catch(() => {});
                            };
                            const off = api.onSpeechEvent((event) => {
                              if (
                                !signal.aborted &&
                                event.requestId === requestId &&
                                event.type === 'progress'
                              )
                                onProgress?.(event);
                            });
                            signal.addEventListener('abort', cancel, { once: true });
                            try {
                              signal.throwIfAborted();
                              return await api.speechChannelAction({
                                requestId,
                                providerId: selected,
                                revision: channel.configuration.revision,
                                name,
                                input,
                              });
                            } finally {
                              signal.removeEventListener('abort', cancel);
                              off();
                            }
                          }}
                          fallback={() => setFallback(true)}
                        />
                      ) : (
                        <SpeechChannelForm
                          channel={channel}
                          options={draft}
                          secrets={secrets}
                          language={language}
                          disabled={pending}
                          canAct={canAct}
                          canChooseFile={editingMimo ? !choosingReference : canAct}
                          models={models}
                          onEdit={edit}
                          onSecret={editSecret}
                          onChooseFile={(key) => void chooseFile(key)}
                        />
                      )}
                      <div className="speech-save-row">
                        <Button
                          type="submit"
                          disabled={
                            pending ||
                            (editingMimo && choosingReference) ||
                            (!changed && !needsActivation) ||
                            !profileName.trim()
                          }
                        >
                          {t('webSearch.save')}
                        </Button>
                        {saved && (
                          <p role="status" className="search-setting-note">
                            {t('speech.saved')}
                          </p>
                        )}
                      </div>
                    </>
                  )}
                  {channel.reason && <p role="alert">{speechFeedback(t, channel.reason)}</p>}
                </section>
              )}
            </form>
            {channel && !['missing', 'disabled', 'failed'].includes(channel.status) && (
              <SpeechChannelTools
                key={`${profileId}:${selected}:${channel.configuration.revision}`}
                channel={channel}
                profileId={profileId}
                canAct={
                  canAct &&
                  channel.descriptor.fields
                    .filter((f) => f.type === 'secret' && f.required)
                    .every((f) => channel.configuration.credentials[f.key])
                }
                canPreview={
                  !changed &&
                  (!editingMimo || Boolean(draft[MIMO_REFERENCE_FIELD])) &&
                  view.profiles.some((profile) => profile.profileId === profileId) &&
                  view.enabled &&
                  channel.status === 'ready'
                }
                onVoice={(voice) => {
                  if (channel.descriptor.voiceField) edit(channel.descriptor.voiceField, voice);
                }}
                onModels={setModels}
              />
            )}
          </>
        )}
        {error && (
          <p role="alert" className="search-settings-feedback" data-error="true">
            {speechFeedback(t, error)}
          </p>
        )}
        <Dialog
          open={switchTo !== null}
          onOpenChange={(open) => {
            if (!open) setSwitchTo(null);
          }}
        >
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{t('speechPlugins.unsaved')}</DialogTitle>
              <DialogDescription>{t('speechPlugins.unsavedDescription')}</DialogDescription>
            </DialogHeader>
            <div className="search-settings-actions">
              <Button
                disabled={pending}
                onClick={() =>
                  void save().then((ok) => {
                    if (ok && switchTo) {
                      select(switchTo);
                      setSwitchTo(null);
                    }
                  })
                }
              >
                {t('speechPlugins.saveAndSwitch')}
              </Button>
              <Button
                variant="outline"
                disabled={pending}
                onClick={() => {
                  if (switchTo) select(switchTo);
                  setSwitchTo(null);
                }}
              >
                {t('speechPlugins.discard')}
              </Button>
              <Button variant="ghost" disabled={pending} onClick={() => setSwitchTo(null)}>
                {t('speechPlugins.cancel')}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      </div>
    </section>
  );
}
