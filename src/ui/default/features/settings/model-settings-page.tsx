import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type {
  ModelServiceVendor,
  ModelSettingsView,
  SaveModelSettingsInput,
} from '../../../../shared/contracts/chat';
import { Button } from '../../components/ui/button';
import { ModelVendorIcon } from '../../components/model-vendor-icon';
import { indexChannels } from './model-channel-index';
import { ModelProfileForm } from './model-profile-form';
import { PluginModelProfileForm } from './plugin-model-profile-form';
import { ModelProfileList } from './model-profile-list';
import { ModelChannelPicker, ModelServicePicker } from './model-service-picker';
import { createProfileDraft, type ModelProfileDraft } from './model-profile-draft';

interface ModelSettingsPageProps {
  vendors: ModelServiceVendor[];
  settings: ModelSettingsView;
  isLoading: boolean;
  isSaving: boolean;
  openRevision: number;
  onSave: (input: SaveModelSettingsInput) => Promise<void>;
  onSelect: (profileId: string, offeringId?: string) => Promise<void>;
  onRemove: (profileId: string) => Promise<void>;
  onRefreshPluginProvider?: (providerId: string) => Promise<void>;
  onSetPluginDefaultModel?: (profileId: string, offeringId: string) => Promise<void>;
}

type PageView =
  | { kind: 'list' }
  | { kind: 'choose'; vendorId: string | null }
  /** 新档案返回对应服务商的套餐页，单渠道直接返回服务商列表。 */
  | {
      kind: 'edit';
      providerId: string;
      profileId: string | null;
      from: { kind: 'list' } | { kind: 'choose'; vendorId: string | null };
    };

const draftKey = (view: Extract<PageView, { kind: 'edit' }>) =>
  view.profileId ? `profile:${view.profileId}` : `new:${view.providerId}`;

export function ModelSettingsPage({
  vendors,
  settings,
  isLoading,
  isSaving,
  openRevision,
  onSave,
  onSelect,
  onRemove,
  onRefreshPluginProvider,
  onSetPluginDefaultModel,
}: ModelSettingsPageProps) {
  const { t } = useTranslation('shell');
  const [view, setView] = useState<PageView>({ kind: 'list' });
  const [drafts, setDrafts] = useState<Record<string, ModelProfileDraft>>({});
  const [message, setMessage] = useState<'saved' | 'failed' | null>(null);
  const channels = useMemo(() => indexChannels(vendors), [vendors]);
  const manualVendors = vendors.filter((vendor) => vendor.source !== 'plugin');
  const selectedVendor =
    view.kind === 'choose'
      ? manualVendors.find(
          (vendor) => vendor.vendorId === view.vendorId && vendor.channels.length > 1,
        )
      : undefined;
  const selectedVendorId = selectedVendor?.vendorId ?? null;
  const page = useRef<HTMLElement>(null);
  // 服务商列表与套餐页分别记住离开时的位置，返回后恢复键盘焦点。
  const positions = useRef(new Map<string | null, { id: string; top: number }>());
  const rememberChoice = (id: string) => {
    positions.current.set(selectedVendorId, { id, top: page.current?.scrollTop ?? 0 });
  };
  useLayoutEffect(() => {
    const container = page.current;
    if (!container || isLoading) return;
    if (view.kind === 'list') positions.current.clear();
    const previous = view.kind === 'choose' ? positions.current.get(selectedVendorId) : undefined;
    container.scrollTop = previous?.top ?? 0;
    if (previous) {
      positions.current.delete(selectedVendorId);
      const attribute = selectedVendorId ? 'data-provider-id' : 'data-vendor-id';
      container
        .querySelector<HTMLButtonElement>(`[${attribute}="${CSS.escape(previous.id)}"]`)
        ?.focus({ preventScroll: true });
    }
  }, [view, selectedVendorId, isLoading]);
  useEffect(() => {
    setView({ kind: 'list' });
    setMessage(null);
  }, [openRevision]);

  const go = (next: PageView) => {
    setView(next);
    setMessage(null);
  };
  const addChannel = (providerId: string) =>
    go({
      kind: 'edit',
      providerId,
      profileId: null,
      from: { kind: 'choose', vendorId: selectedVendorId },
    });
  const runAction = async (action: () => Promise<void>) => {
    setMessage(null);
    try {
      await action();
      return true;
    } catch {
      setMessage('failed');
      return false;
    }
  };

  const editing = view.kind === 'edit' ? view : null;
  const editedEntry = editing ? channels.get(editing.providerId) : undefined;
  const editedProfile = editing?.profileId
    ? settings.profiles.find((profile) => profile.profileId === editing.profileId)
    : undefined;
  const editingTargetMissing = Boolean(
    !isLoading && editing?.profileId && (!editedProfile || !editedEntry),
  );
  useEffect(() => {
    if (editingTargetMissing) {
      setView({ kind: 'list' });
    }
  }, [editingTargetMissing]);
  const showingEditor = !isLoading && Boolean(editing && editedEntry && !editingTargetMissing);

  return (
    <section aria-labelledby="model-settings-heading" className="settings-page" ref={page}>
      <div className="settings-page-content" data-view={view.kind}>
        {!showingEditor && (
          <header className="settings-page-header">
            <div className="settings-model-heading-row">
              <div>
                <h1 id="model-settings-heading">
                  {selectedVendor ? (
                    <>
                      <ModelVendorIcon
                        vendorId={selectedVendor.vendorId}
                        size="var(--ui-icon-brand)"
                      />
                      {selectedVendor.name}
                    </>
                  ) : view.kind === 'list' ? (
                    t('chat.modelSettings')
                  ) : (
                    t('settings.addService')
                  )}
                </h1>
                {view.kind === 'list' && <p>{t('settings.modelSettingsDescription')}</p>}
              </div>
              {view.kind === 'list' && (
                <Button
                  className="settings-add-service"
                  disabled={isSaving || isLoading}
                  onClick={() => go({ kind: 'choose', vendorId: null })}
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
        ) : view.kind === 'list' ? (
          <ModelProfileList
            channels={channels}
            isSaving={isSaving}
            onEdit={(profile) =>
              go({
                kind: 'edit',
                providerId: profile.providerId,
                profileId: profile.profileId,
                from: { kind: 'list' },
              })
            }
            onRemove={(profileId) => runAction(() => onRemove(profileId))}
            onSelect={(profileId) => runAction(() => onSelect(profileId))}
            {...(onRefreshPluginProvider
              ? {
                  onRefreshPluginProvider: (providerId: string) =>
                    runAction(() => onRefreshPluginProvider(providerId)),
                }
              : {})}
            settings={settings}
          />
        ) : view.kind === 'choose' ? (
          <>
            <Button
              className="settings-model-back"
              disabled={isSaving}
              onClick={() =>
                go(selectedVendor ? { kind: 'choose', vendorId: null } : { kind: 'list' })
              }
              size="sm"
              variant="ghost"
            >
              <ArrowLeft aria-hidden="true" />
              {t(selectedVendor ? 'settings.backToProviders' : 'settings.backToProfiles')}
            </Button>
            {selectedVendor ? (
              <ModelChannelPicker
                vendor={selectedVendor}
                profiles={settings.profiles}
                onChoose={(providerId) => {
                  rememberChoice(providerId);
                  addChannel(providerId);
                }}
              />
            ) : (
              <ModelServicePicker
                vendors={manualVendors}
                onChoose={(vendor) => {
                  rememberChoice(vendor.vendorId);
                  const single = vendor.channels.length === 1 ? vendor.channels[0] : undefined;
                  if (single) addChannel(single.providerId);
                  else go({ kind: 'choose', vendorId: vendor.vendorId });
                }}
              />
            )}
          </>
        ) : editing && editedEntry ? (
          <>
            <Button
              className="settings-model-back"
              disabled={isSaving}
              onClick={() => go(editing.from)}
              size="sm"
              variant="ghost"
            >
              <ArrowLeft aria-hidden="true" />
              {t(
                editing.from.kind === 'list'
                  ? 'settings.backToProfiles'
                  : editing.from.vendorId
                    ? 'settings.backToChannels'
                    : 'settings.backToProviders',
              )}
            </Button>
            {editedProfile?.source === 'plugin' || editedEntry.channel.source === 'plugin' ? (
              editedProfile ? (
                <PluginModelProfileForm
                  channel={editedEntry.channel}
                  isActive={settings.activeProfileId === editedProfile.profileId}
                  isSaving={isSaving}
                  key={editedProfile.profileId}
                  {...(onRefreshPluginProvider
                    ? {
                        onRefresh: async () => {
                          await runAction(() => onRefreshPluginProvider(editedProfile.providerId));
                        },
                      }
                    : {})}
                  onSaveDefaultModel={(offeringId) =>
                    onSetPluginDefaultModel
                      ? onSetPluginDefaultModel(editedProfile.profileId, offeringId)
                      : onSelect(editedProfile.profileId, offeringId)
                  }
                  onSaved={() => {
                    setView({ kind: 'list' });
                    setMessage('saved');
                  }}
                  profile={editedProfile}
                  vendorId={editedEntry.vendorId}
                />
              ) : null
            ) : (
              <ModelProfileForm
                channel={editedEntry.channel}
                draft={
                  drafts[draftKey(editing)] ??
                  createProfileDraft(editedEntry.channel, editedProfile)
                }
                isActive={Boolean(
                  editedProfile && settings.activeProfileId === editedProfile.profileId,
                )}
                isSaving={isSaving}
                key={draftKey(editing)}
                makeActive={
                  editedEntry.channel.runnable &&
                  (settings.activeProfileId === editing.profileId || !settings.activeProfileId)
                }
                onDraftChange={(draft) =>
                  setDrafts((previous) => ({ ...previous, [draftKey(editing)]: draft }))
                }
                onSave={onSave}
                onSaved={() => {
                  setDrafts((previous) => {
                    const next = { ...previous };
                    delete next[draftKey(editing)];
                    return next;
                  });
                  setView({ kind: 'list' });
                  setMessage('saved');
                }}
                profile={editedProfile}
                vendorId={editedEntry.vendorId}
              />
            )}
          </>
        ) : null}
      </div>
    </section>
  );
}
