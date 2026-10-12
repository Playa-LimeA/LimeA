import { useRef, useState } from 'react';
import { Bot } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { ModelServiceVendor, ModelSettingsView } from '../../../../shared/contracts/chat';
import { ModelVendorIcon } from '../../components/model-vendor-icon';
import { ModelIcon } from '../../components/model-icon';
import { Select } from '../../components/ui/select';

interface ModelProfileSelectorProps {
  vendors: ModelServiceVendor[];
  settings: ModelSettingsView;
  disabled: boolean;
  onSelect: (profileId: string, offeringId?: string) => Promise<void>;
}

/** 档案提供共享连接，第二级只能选择该档案保存的模型。 */
export function ModelProfileSelector({
  vendors,
  settings,
  disabled,
  onSelect,
}: ModelProfileSelectorProps) {
  const { t } = useTranslation('shell');
  const [isPending, setIsPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const pending = useRef(false);
  const channels = vendors.flatMap((vendor) => vendor.channels);
  const active = settings.profiles.find(
    (profile) => profile.profileId === settings.activeProfileId,
  );
  const channel = channels.find((candidate) => candidate.providerId === active?.providerId);
  const vendor = vendors.find((candidate) =>
    candidate.channels.some((entry) => entry.providerId === active?.providerId),
  );
  const selectedModelIds = new Set(active?.models.map((entry) => entry.offeringId));
  const models = channel?.models.filter((model) => selectedModelIds.has(model.offeringId)) ?? [];
  const selected = models.find((model) => model.offeringId === settings.offeringId);
  const isDisabled = disabled || isPending;
  const select = async (profileId: string, offeringId?: string) => {
    if (isDisabled || pending.current) return;
    pending.current = true;
    setIsPending(true);
    setFailed(false);
    try {
      await onSelect(profileId, offeringId);
    } catch {
      setFailed(true);
    } finally {
      pending.current = false;
      setIsPending(false);
    }
  };

  return (
    <>
      <div className="chat-composer-model-selector">
        <label className="chat-composer-select chat-composer-profile-select">
          {vendor ? (
            <ModelVendorIcon size="var(--ui-icon-md)" vendorId={vendor.vendorId} />
          ) : (
            <Bot aria-hidden="true" className="size-icon-md" />
          )}
          <Select
            aria-label={t('chat.provider')}
            className="chat-composer-select-trigger"
            disabled={isDisabled}
            onValueChange={(value) => {
              void select(value);
            }}
            options={settings.profiles.map((profile) => {
              const profileChannel = channels.find(
                (candidate) => candidate.providerId === profile.providerId,
              );
              const available =
                profileChannel?.runnableProtocols.includes(profile.protocol) &&
                profileChannel.models.some(
                  (model) => model.offeringId === profile.defaultOfferingId,
                );
              return {
                value: profile.profileId,
                label: `${profile.name}${available ? '' : ` · ${t(profileChannel ? 'chat.modelUnavailable' : 'chat.modelOfferingUnavailable')}`}`,
                disabled: !available,
              };
            })}
            placeholder={t('chat.provider')}
            title={active?.name ?? t('chat.provider')}
            value={active?.profileId}
          />
        </label>
        <label className="chat-composer-select chat-composer-offering-select">
          {selected && <ModelIcon model={selected} size="var(--ui-icon-md)" />}
          <Select
            aria-label={t('chat.model')}
            className="chat-composer-select-trigger"
            disabled={
              isDisabled ||
              !active ||
              !channel?.runnableProtocols.includes(active.protocol) ||
              models.length === 0
            }
            onValueChange={(value) => {
              if (active) void select(active.profileId, value);
            }}
            options={models.map((model) => ({ value: model.offeringId, label: model.modelName }))}
            placeholder={active ? t('chat.modelOfferingUnavailable') : t('chat.model')}
            title={selected?.apiModelId ?? t('chat.model')}
            value={selected?.offeringId}
          />
        </label>
      </div>
      {failed && (
        <span className="chat-composer-model-error" role="alert">
          {t('chat.modelSettingError')}
        </span>
      )}
    </>
  );
}
