import { useRef, useState } from 'react';
import { Check, ChevronDown, ChevronRight, PackagePlus } from 'lucide-react';
import { DropdownMenu } from 'radix-ui';
import { useTranslation } from 'react-i18next';
import type { ModelServiceVendor, ModelSettingsView } from '../../../../shared/contracts/chat';
import { canCallModelProfile } from '../../../../shared/models/model-endpoint';
import { ModelVendorIcon } from '../../components/model-vendor-icon';
import { ModelIcon } from '../../components/model-icon';

interface ModelProfileSelectorProps {
  vendors: ModelServiceVendor[];
  settings: ModelSettingsView;
  disabled: boolean;
  onSelect: (profileId: string, offeringId?: string) => Promise<void>;
  onOpenSettings: () => void;
}

/** 把档案与模型选择合并到一张菜单中；请求仍只使用所选档案保存的模型。 */
export function ModelProfileSelector({
  vendors,
  settings,
  disabled,
  onSelect,
  onOpenSettings,
}: ModelProfileSelectorProps) {
  const { t } = useTranslation('shell');
  const [isPending, setIsPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const pending = useRef(false);
  const channels = vendors.flatMap((vendor) => vendor.channels);
  const active = settings.profiles.find(
    (profile) => profile.profileId === settings.activeProfileId,
  );
  const activeChannel = channels.find((candidate) => candidate.providerId === active?.providerId);
  const activeVendor = vendors.find((candidate) =>
    candidate.channels.some((entry) => entry.providerId === active?.providerId),
  );
  const selectedModelIds = new Set(active?.models.map((entry) => entry.offeringId));
  const activeModels =
    activeChannel?.models.filter((model) => selectedModelIds.has(model.offeringId)) ?? [];
  const selected = activeModels.find((model) => model.offeringId === settings.offeringId);
  const isDisabled = disabled || isPending;

  const profiles = settings.profiles.map((profile) => {
    const channel = channels.find((candidate) => candidate.providerId === profile.providerId);
    const vendor = vendors.find((candidate) =>
      candidate.channels.some((entry) => entry.providerId === profile.providerId),
    );
    const offeringIds = new Set(profile.models.map((entry) => entry.offeringId));
    const models = channel?.models.filter((model) => offeringIds.has(model.offeringId)) ?? [];
    return { profile, channel, vendor, models };
  });

  const select = async (profileId: string, offeringId: string) => {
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
        <DropdownMenu.Root>
          <DropdownMenu.Trigger asChild>
            <button
              aria-label={`${t('chat.selectModel')}: ${selected?.modelName ?? active?.name ?? t('chat.selectModel')}`}
              className="chat-composer-model-trigger"
              disabled={isDisabled}
              title={selected?.apiModelId ?? active?.name ?? t('chat.selectModel')}
              type="button"
            >
              {selected ? (
                <ModelIcon model={selected} size="var(--ui-icon-md)" />
              ) : activeVendor ? (
                <ModelVendorIcon size="var(--ui-icon-md)" vendorId={activeVendor.vendorId} />
              ) : (
                <PackagePlus aria-hidden="true" className="size-icon-md" />
              )}
              <span className="chat-composer-model-trigger-label">
                {selected
                  ? selected.modelName
                  : active
                    ? t('chat.modelOfferingUnavailable')
                    : t('chat.selectModel')}
              </span>
              <ChevronDown aria-hidden="true" className="chat-composer-model-trigger-chevron" />
            </button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content
              align="start"
              className="chat-model-menu-content"
              collisionPadding={8}
              side="top"
              sideOffset={8}
            >
              <div className="chat-model-menu-list">
                {profiles.map(({ profile, channel, vendor, models }) => {
                  const label = channel?.name ?? vendor?.name ?? profile.name;
                  const canOpen = models.some((model) =>
                    canCallModelProfile(profile, channel, model.offeringId),
                  );
                  return (
                    <DropdownMenu.Sub key={profile.profileId}>
                      <DropdownMenu.SubTrigger
                        className="chat-model-menu-provider"
                        data-profile-id={profile.profileId}
                        disabled={isDisabled || !canOpen}
                        title={profile.name}
                      >
                        <ModelVendorIcon
                          className="chat-model-menu-vendor-icon"
                          size="var(--ui-icon-md)"
                          vendorId={vendor?.vendorId ?? ''}
                        />
                        <span className="chat-model-menu-provider-copy">
                          <span className="chat-model-menu-provider-label">{label}</span>
                          {profile.name !== label && (
                            <small className="chat-model-menu-profile-name">{profile.name}</small>
                          )}
                        </span>
                        <ChevronRight
                          aria-hidden="true"
                          className="chat-model-menu-submenu-chevron"
                        />
                      </DropdownMenu.SubTrigger>
                      <DropdownMenu.Portal>
                        <DropdownMenu.SubContent
                          align="start"
                          className="chat-model-menu-subcontent"
                          collisionPadding={8}
                          sideOffset={5}
                        >
                          <div className="chat-model-menu-list">
                            {models.map((model) => {
                              const isSelected =
                                settings.activeProfileId === profile.profileId &&
                                settings.offeringId === model.offeringId;
                              return (
                                <DropdownMenu.Item
                                  className="chat-model-menu-item"
                                  data-offering-id={model.offeringId}
                                  data-selected={isSelected}
                                  disabled={
                                    isDisabled ||
                                    !canCallModelProfile(profile, channel, model.offeringId)
                                  }
                                  key={model.offeringId}
                                  onSelect={() => void select(profile.profileId, model.offeringId)}
                                  title={model.apiModelId}
                                >
                                  <ModelIcon model={model} size="var(--ui-icon-lg)" />
                                  <span className="chat-model-menu-item-label">
                                    {model.modelName}
                                  </span>
                                  {isSelected && (
                                    <Check aria-hidden="true" className="size-icon-sm" />
                                  )}
                                </DropdownMenu.Item>
                              );
                            })}
                          </div>
                        </DropdownMenu.SubContent>
                      </DropdownMenu.Portal>
                    </DropdownMenu.Sub>
                  );
                })}
              </div>
              <DropdownMenu.Separator className="chat-model-menu-separator" />
              <DropdownMenu.Item
                className="chat-model-menu-action"
                disabled={isDisabled}
                onSelect={onOpenSettings}
              >
                <PackagePlus aria-hidden="true" className="size-icon-md" />
                <span>{t('chat.addModel')}</span>
              </DropdownMenu.Item>
              <DropdownMenu.Arrow className="chat-model-menu-arrow" height={6} width={12} />
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      </div>
      {failed && (
        <span className="chat-composer-model-error" role="alert">
          {t('chat.modelSettingError')}
        </span>
      )}
    </>
  );
}
