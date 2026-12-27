import { ScrapbookIcon } from '../../components/scrapbook-icon';
import { useState } from 'react';
import { Check, Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { ModelServiceProfile, ModelSettingsView } from '../../../../shared/contracts/chat';
import { canCallModelProfile, getModelEndpoint } from '../../../../shared/models/model-endpoint';
import { Button } from '../../components/ui/button';
import { ModelVendorIcon } from '../../components/model-vendor-icon';
import { indexModels, type ChannelEntry } from './model-channel-index';
import { endpointHost, modelDisplayName } from './model-profile-draft';

interface ModelProfileListProps {
  settings: ModelSettingsView;
  channels: Map<string, ChannelEntry>;
  isSaving: boolean;
  onEdit: (profile: ModelServiceProfile) => void;
  /** 页面负责记录失败；返回值表示是否成功。 */
  onSelect: (profileId: string) => Promise<boolean>;
  onRemove: (profileId: string) => Promise<boolean>;
  onRefreshPluginProvider?: (providerId: string) => Promise<boolean>;
}

export function ModelProfileList({
  settings,
  channels,
  isSaving,
  onEdit,
  onSelect,
  onRemove,
  onRefreshPluginProvider,
}: ModelProfileListProps) {
  const { t } = useTranslation('shell');
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);
  if (settings.profiles.length === 0)
    return (
      <div className="settings-services-empty">
        <ScrapbookIcon name="models" fallback={Plus} className="size-icon-xl" strokeWidth={1.3} />
        <h3>{t('settings.noProfiles')}</h3>
        <p>{t('settings.noServicesDescription')}</p>
      </div>
    );
  return (
    <>
      <h2 className="settings-profile-list-heading">
        {t('settings.configuredProfiles')}
        <span>{settings.profiles.length}</span>
      </h2>
      <div aria-label={t('settings.configuredProfiles')} className="settings-profiles" role="list">
        {settings.profiles.map((profile) => {
          const entry = channels.get(profile.providerId);
          const channel = entry?.channel;
          const models = indexModels(channel);
          const baseURL = getModelEndpoint(profile, channel);
          const isCurrent = settings.activeProfileId === profile.profileId;
          const canSelect = canCallModelProfile(profile, channel);
          const title =
            profile.name === profile.defaultOfferingId
              ? (channel?.name ?? profile.name)
              : profile.name;
          const isPluginProfile = profile.source === 'plugin';
          const status = isPluginProfile
            ? profile.connectionStatus === 'loading'
              ? t('settings.pluginGatewayDetecting')
              : profile.connectionStatus === 'offline' || profile.connectionStatus === 'error'
                ? (profile.connectionReason ?? t('settings.pluginGatewayOffline'))
                : profile.models.length === 0
                  ? t('settings.pluginModelsEmpty')
                  : null
            : isCurrent
              ? null
              : !channel
                ? t('chat.modelOfferingUnavailable')
                : !baseURL
                  ? t('settings.endpointRequired')
                  : !canSelect
                    ? t('chat.modelOfferingUnavailable')
                    : null;
          const run = (action: () => Promise<boolean>) => {
            void action().then((ok) => {
              if (ok) setPendingDelete(null);
            });
          };
          return (
            <article
              className="settings-profile-card"
              data-current={isCurrent}
              key={profile.profileId}
              role="listitem"
            >
              <ModelVendorIcon
                iconUrl={profile.iconUrl ?? channel?.iconUrl}
                vendorId={entry?.vendorId ?? ''}
                size="var(--ui-icon-xl)"
              />
              <div className="settings-profile-card-copy">
                <div className="settings-profile-card-title">
                  <h3 title={profile.name}>{title}</h3>
                  {isCurrent && (
                    <span className="settings-status is-ready">
                      <Check aria-hidden="true" className="size-icon-xs" />
                      {t('settings.currentConnection')}
                    </span>
                  )}
                  {status && <span className="settings-status is-warning">{status}</span>}
                </div>
                <p className="settings-profile-meta">
                  {channel && channel.name !== title && (
                    <span className="settings-profile-meta-item">{channel.name}</span>
                  )}
                  {profile.defaultOfferingId && (
                    <span className="settings-profile-meta-item">
                      {t('settings.defaultModel')}{' '}
                      {modelDisplayName(
                        profile.defaultOfferingId,
                        profile.providerId,
                        models.get(profile.defaultOfferingId),
                      )}
                    </span>
                  )}
                  {profile.models.length > 0 && (
                    <span className="settings-profile-meta-item">
                      {t('settings.availableModels', { count: profile.models.length })}
                    </span>
                  )}
                  {baseURL && (
                    <span
                      className="settings-profile-meta-item settings-profile-endpoint"
                      title={baseURL}
                    >
                      {endpointHost(baseURL)}
                    </span>
                  )}
                </p>
              </div>
              <div className="settings-profile-actions">
                {isPluginProfile ? (
                  <>
                    {!isCurrent && (
                      <Button
                        disabled={isSaving || !canSelect}
                        onClick={() => run(() => onSelect(profile.profileId))}
                        size="xs"
                        variant="ghost"
                      >
                        {t('settings.useService')}
                      </Button>
                    )}
                    <Button
                      disabled={isSaving || !channel}
                      onClick={() => onEdit(profile)}
                      size="xs"
                      variant="outline"
                    >
                      <ScrapbookIcon name="edit-file" fallback={Pencil} className="size-icon-sm" />
                      {t('settings.editServiceAction')}
                    </Button>
                    {onRefreshPluginProvider && (
                      <Button
                        disabled={isSaving}
                        onClick={() => run(() => onRefreshPluginProvider(profile.providerId))}
                        size="xs"
                        variant="outline"
                      >
                        <ScrapbookIcon
                          name="retry-reply"
                          fallback={RefreshCw}
                          className="size-icon-sm"
                        />
                        {t('settings.refreshPluginModels')}
                      </Button>
                    )}
                  </>
                ) : pendingDelete === profile.profileId ? (
                  <>
                    <span>{t('settings.removeProfileQuestion')}</span>
                    <Button
                      disabled={isSaving}
                      onClick={() => run(() => onRemove(profile.profileId))}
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
                    {!isCurrent && (
                      <Button
                        disabled={isSaving || !canSelect}
                        onClick={() => run(() => onSelect(profile.profileId))}
                        size="xs"
                        variant="ghost"
                      >
                        {t('settings.useService')}
                      </Button>
                    )}
                    <Button
                      disabled={isSaving || !channel}
                      onClick={() => onEdit(profile)}
                      size="xs"
                      variant="outline"
                    >
                      <ScrapbookIcon name="edit-file" fallback={Pencil} className="size-icon-sm" />
                      {t('settings.editServiceAction')}
                    </Button>
                    <Button
                      aria-label={`${t('settings.removeService')} ${profile.name}`}
                      className="settings-remove-service"
                      disabled={isSaving}
                      onClick={() => setPendingDelete(profile.profileId)}
                      size="icon-xs"
                      title={t('settings.removeService')}
                      variant="ghost"
                    >
                      <ScrapbookIcon
                        name="delete-file"
                        fallback={Trash2}
                        className="size-icon-sm"
                      />
                    </Button>
                  </>
                )}
              </div>
            </article>
          );
        })}
      </div>
    </>
  );
}
