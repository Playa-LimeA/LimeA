import { useEffect, useState } from 'react';
import { ArrowLeft, Check, ChevronRight, Pencil, Plus, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type {
  ModelServiceProfile,
  ModelServiceVendor,
  ModelSettingsView,
  SaveModelSettingsInput,
} from '../../../../shared/contracts/chat';
import { canCallModelProfile, getModelEndpoint } from '../../../../shared/models/model-endpoint';
import { Button } from '../../components/ui/button';
import { ModelVendorIcon } from '../../components/model-vendor-icon';
import { ModelProfileForm } from './model-profile-form';
import type { ModelProfileDraft } from './model-profile-form';

interface ModelSettingsPageProps {
  vendors: ModelServiceVendor[];
  settings: ModelSettingsView;
  isLoading: boolean;
  isSaving: boolean;
  openRevision: number;
  onSave: (input: SaveModelSettingsInput) => Promise<void>;
  onSelect: (profileId: string, offeringId?: string) => Promise<void>;
  onRemove: (profileId: string) => Promise<void>;
}
interface Editor {
  providerId: string;
  profileId: string | null;
}

export function ModelSettingsPage({
  vendors,
  settings,
  isLoading,
  isSaving,
  openRevision,
  onSave,
  onSelect,
  onRemove,
}: ModelSettingsPageProps) {
  const { t } = useTranslation('shell');
  const [view, setView] = useState<'list' | 'choose' | 'edit'>('list');
  const [vendorId, setVendorId] = useState('');
  const [editor, setEditor] = useState<Editor | null>(null);
  const [drafts, setDrafts] = useState<Record<string, ModelProfileDraft>>({});
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);
  const [message, setMessage] = useState<'saved' | 'failed' | null>(null);
  const channels = vendors.flatMap((vendor) => vendor.channels);
  const selectedVendor = vendors.find((vendor) => vendor.vendorId === vendorId);
  const editedChannel = channels.find((channel) => channel.providerId === editor?.providerId);
  const editedVendor = vendors.find((vendor) =>
    vendor.channels.some((channel) => channel.providerId === editor?.providerId),
  );
  const editedProfile = settings.profiles.find(
    (profile) => profile.profileId === editor?.profileId,
  );
  const showingEditor = !isLoading && view === 'edit' && Boolean(editedChannel && editor);
  const draftId = editor
    ? editor.profileId
      ? `profile:${editor.profileId}`
      : `new:${editor.providerId}`
    : '';
  useEffect(() => {
    setView('list');
    setMessage(null);
    setPendingDelete(null);
  }, [openRevision]);

  const openAdd = () => {
    setVendorId('');
    setEditor(null);
    setView('choose');
    setMessage(null);
  };
  const changeProfile = async (action: () => Promise<void>) => {
    setMessage(null);
    try {
      await action();
      setPendingDelete(null);
    } catch {
      setMessage('failed');
    }
  };
  const initialDraft = (profile: ModelServiceProfile | undefined): ModelProfileDraft => {
    const initialOfferingId = editedChannel?.defaultOfferingId ?? '';
    const protocol = profile?.protocol ?? editedChannel?.defaultProtocol ?? 'chat-completions';
    return {
      name: profile?.name ?? editedChannel?.name ?? '',
      protocol,
      apiKey: '',
      baseURL: profile?.baseURL ?? editedChannel?.protocolBaseURLs[protocol] ?? '',
      defaultOfferingId: profile?.defaultOfferingId ?? initialOfferingId,
      models:
        profile?.models ??
        (initialOfferingId ? [{ offeringId: initialOfferingId, settings: {} }] : []),
    };
  };

  return (
    <section aria-labelledby="model-settings-heading" className="settings-page">
      <div className="settings-page-content" data-view={view}>
        {!showingEditor && (
          <header className="settings-page-header">
            <div className="settings-model-heading-row">
              <div>
                <h1 id="model-settings-heading">
                  {view === 'list'
                    ? t('chat.modelSettings')
                    : editor?.profileId && view === 'edit'
                      ? t('settings.editProfile')
                      : t('settings.addService')}
                </h1>
                {view === 'list' && (
                  <p className="mt-2 text-ui-sm leading-relaxed text-muted-foreground">
                    {t('settings.modelSettingsDescription')}
                  </p>
                )}
              </div>
              {view === 'list' && (
                <Button
                  className="settings-add-service"
                  disabled={isSaving || isLoading}
                  onClick={openAdd}
                  size="sm"
                >
                  <Plus aria-hidden="true" className="size-icon-md" />
                  {t('settings.addService')}
                </Button>
              )}
            </div>
          </header>
        )}
        {message && (
          <div
            className={
              message === 'saved'
                ? 'settings-save-success settings-page-feedback'
                : 'model-form-error settings-page-feedback'
            }
            role={message === 'saved' ? 'status' : 'alert'}
          >
            {t(message === 'saved' ? 'chat.settingsSaved' : 'chat.modelSettingError')}
          </div>
        )}
        {isLoading ? (
          <p className="settings-model-empty" role="status">
            {t('settings.modelsLoading')}
          </p>
        ) : view === 'list' ? (
          <>
            <h2 className="settings-profile-list-heading">
              {t('settings.configuredProfiles')}
              <span>{settings.profiles.length}</span>
            </h2>
            {settings.profiles.length === 0 ? (
              <div className="settings-services-empty">
                <Plus aria-hidden="true" className="size-icon-xl" strokeWidth={1.3} />
                <h3>{t('settings.noProfiles')}</h3>
                <p>{t('settings.noServicesDescription')}</p>
              </div>
            ) : (
              <div
                aria-label={t('settings.configuredProfiles')}
                className="settings-profiles"
                role="list"
              >
                {settings.profiles.map((profile) => {
                  const channel = channels.find(
                    (candidate) => candidate.providerId === profile.providerId,
                  );
                  const vendor = vendors.find((candidate) =>
                    candidate.channels.some((item) => item.providerId === profile.providerId),
                  );
                  const model = channel?.models.find(
                    (candidate) => candidate.offeringId === profile.defaultOfferingId,
                  );
                  const baseURL = getModelEndpoint(profile, channel);
                  const isCurrent = settings.activeProfileId === profile.profileId;
                  const canSelect = canCallModelProfile(profile, channel);
                  return (
                    <article
                      className="settings-profile-card"
                      key={profile.profileId}
                      role="listitem"
                    >
                      <div className="settings-profile-card-header">
                        <ModelVendorIcon
                          vendorId={vendor?.vendorId ?? ''}
                          size="var(--ui-icon-xl)"
                        />
                        <h3 title={profile.name}>
                          {profile.name === profile.defaultOfferingId
                            ? (channel?.name ?? profile.name)
                            : profile.name}
                        </h3>
                        <span className={`settings-status${isCurrent ? ' is-ready' : ''}`}>
                          {isCurrent && <Check aria-hidden="true" className="size-icon-xs" />}
                          {isCurrent
                            ? t('settings.currentConnection')
                            : canSelect
                              ? t('settings.modelReady')
                              : t(
                                  baseURL
                                    ? 'chat.modelOfferingUnavailable'
                                    : 'settings.endpointRequired',
                                )}
                        </span>
                      </div>
                      <p className="settings-profile-channel">
                        {channel?.name ?? t('chat.modelOfferingUnavailable')}
                        <span>
                          {t('settings.availableModels', { count: profile.models.length })}
                        </span>
                      </p>
                      <p className="settings-profile-model">
                        {t('settings.defaultModel')}:{' '}
                        {model?.modelName ?? profile.defaultOfferingId}
                      </p>
                      <p className="settings-profile-endpoint" title={baseURL}>
                        {baseURL ?? t('settings.endpointNotConfigured')}
                      </p>
                      <div className="settings-profile-model-tags">
                        {profile.models.slice(0, 3).map((item) => (
                          <span key={item.offeringId}>
                            {channel?.models.find(
                              (candidate) => candidate.offeringId === item.offeringId,
                            )?.modelName ?? item.offeringId}
                          </span>
                        ))}
                        {profile.models.length > 3 && <span>+{profile.models.length - 3}</span>}
                      </div>
                      <div className="settings-profile-actions">
                        {pendingDelete === profile.profileId ? (
                          <>
                            <span>{t('settings.removeProfileQuestion')}</span>
                            <Button
                              disabled={isSaving}
                              onClick={() => void changeProfile(() => onRemove(profile.profileId))}
                              size="xs"
                              variant="destructive"
                            >
                              {t('settings.removeService')}
                            </Button>
                            <Button
                              disabled={isSaving}
                              onClick={() => setPendingDelete(null)}
                              size="xs"
                              variant="ghost"
                            >
                              {t('chat.cancel')}
                            </Button>
                          </>
                        ) : (
                          <>
                            <Button
                              disabled={isSaving || !channel}
                              onClick={() => {
                                if (channel) {
                                  setEditor({
                                    profileId: profile.profileId,
                                    providerId: channel.providerId,
                                  });
                                  setView('edit');
                                  setMessage(null);
                                }
                              }}
                              size="xs"
                              variant="outline"
                            >
                              <Pencil aria-hidden="true" className="size-icon-sm" />
                              {t('settings.editServiceAction')}
                            </Button>
                            <Button
                              disabled={isSaving || isCurrent || !canSelect}
                              onClick={() => void changeProfile(() => onSelect(profile.profileId))}
                              size="xs"
                              variant="ghost"
                            >
                              {t('settings.useService')}
                            </Button>
                            <Button
                              aria-label={`${t('settings.removeService')} ${profile.name}`}
                              className="settings-remove-service"
                              disabled={isSaving}
                              onClick={() => setPendingDelete(profile.profileId)}
                              size="icon-xs"
                              variant="ghost"
                            >
                              <Trash2 aria-hidden="true" className="size-icon-sm" />
                            </Button>
                          </>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </>
        ) : view === 'choose' ? (
          <>
            <Button
              className="settings-model-back"
              disabled={isSaving}
              onClick={() => setView('list')}
              size="sm"
              variant="ghost"
            >
              <ArrowLeft aria-hidden="true" />
              {t('settings.backToProfiles')}
            </Button>
            <div className="settings-service-picker">
              <h2>{t('settings.chooseVendor')}</h2>
              <div
                aria-label={t('settings.chooseVendor')}
                className="settings-vendor-grid"
                role="group"
              >
                {vendors.map((vendor) => (
                  <Button
                    aria-pressed={vendor.vendorId === vendorId}
                    className="settings-vendor-card"
                    data-vendor-id={vendor.vendorId}
                    key={vendor.vendorId}
                    onClick={() => setVendorId(vendor.vendorId)}
                    variant="outline"
                  >
                    <ModelVendorIcon vendorId={vendor.vendorId} size="var(--ui-icon-brand)" />
                    <span>{vendor.name}</span>
                    <ChevronRight
                      aria-hidden="true"
                      className="settings-vendor-chevron size-icon-md"
                    />
                  </Button>
                ))}
              </div>
              {selectedVendor ? (
                <section className="settings-channel-picker">
                  <h2>{t('settings.chooseChannel')}</h2>
                  <p>{t('settings.channelsDescription')}</p>
                  <div
                    aria-label={t('settings.chooseChannel')}
                    className="settings-channel-grid"
                    role="group"
                  >
                    {selectedVendor.channels.map((channel) => (
                      <Button
                        className="settings-channel-card"
                        data-provider-id={channel.providerId}
                        disabled={channel.models.length === 0}
                        key={channel.providerId}
                        onClick={() => {
                          setEditor({ providerId: channel.providerId, profileId: null });
                          setView('edit');
                        }}
                        variant="outline"
                      >
                        <ModelVendorIcon
                          vendorId={selectedVendor.vendorId}
                          size="var(--ui-icon-xl)"
                        />
                        <span className="settings-channel-card-copy">
                          <span>{channel.name}</span>
                          <small>
                            {t('settings.availableModels', { count: channel.models.length })}
                          </small>
                        </span>
                        <ChevronRight
                          aria-hidden="true"
                          className="settings-vendor-chevron size-icon-md"
                        />
                      </Button>
                    ))}
                  </div>
                </section>
              ) : (
                <p className="settings-select-vendor-hint">{t('settings.chooseVendorHint')}</p>
              )}
            </div>
          </>
        ) : editor && editedChannel ? (
          <>
            <Button
              className="settings-model-back"
              disabled={isSaving}
              onClick={() => setView(editor.profileId ? 'list' : 'choose')}
              size="sm"
              variant="ghost"
            >
              <ArrowLeft aria-hidden="true" />
              {t(editor.profileId ? 'settings.backToProfiles' : 'settings.backToSelection')}
            </Button>
            <ModelProfileForm
              channel={editedChannel}
              draft={drafts[draftId] ?? initialDraft(editedProfile)}
              vendorId={editedVendor?.vendorId ?? ''}
              isActive={Boolean(
                editedProfile && settings.activeProfileId === editedProfile.profileId,
              )}
              isSaving={isSaving}
              key={draftId}
              profile={editedProfile}
              makeActive={
                editedChannel.runnable &&
                (settings.activeProfileId === editor.profileId || !settings.activeProfileId)
              }
              onDraftChange={(draft) =>
                setDrafts((previous) => ({ ...previous, [draftId]: draft }))
              }
              onSave={onSave}
              onSaved={() => {
                setDrafts((previous) => {
                  const next = { ...previous };
                  delete next[draftId];
                  return next;
                });
                setView('list');
                setMessage('saved');
              }}
            />
          </>
        ) : null}
      </div>
    </section>
  );
}
