import { useRef, useState } from 'react';
import { Check, ChevronDown, ChevronRight, PackagePlus } from 'lucide-react';
import { ScrapbookIcon } from '../../components/scrapbook-icon';
import { DropdownMenu } from 'radix-ui';
import { useTranslation } from 'react-i18next';
import type {
  ChatModelOption,
  ModelServiceVendor,
  ModelSettingsView,
} from '../../../../shared/contracts/chat';
import { canCallModelProfile } from '../../../../shared/models/model-endpoint';
import { ModelVendorIcon } from '../../components/model-vendor-icon';
import { ModelIcon } from '../../components/model-icon';

interface ModelProfileSelectorProps {
  vendors: ModelServiceVendor[];
  settings: ModelSettingsView;
  disabled: boolean;
  onSelect: (profileId: string, offeringId?: string) => Promise<void>;
  onOpenSettings: () => void;
  followDefault?: { active: boolean; select: () => Promise<void> };
}

/** 把档案与模型选择合并到一张菜单中；请求仍只使用所选档案保存的模型。 */
export function ModelProfileSelector({
  vendors,
  settings,
  disabled,
  onSelect,
  onOpenSettings,
  followDefault,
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
  const selected =
    followDefault && !settings.configured
      ? undefined
      : activeModels.find((model) => model.offeringId === settings.offeringId);
  const modelLabel =
    selected?.modelName ??
    (active || (followDefault && !followDefault.active)
      ? t('chat.modelOfferingUnavailable')
      : t('chat.selectModel'));
  const label = followDefault?.active
    ? t('chat.team.replyModelFollowing', { model: modelLabel })
    : modelLabel;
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

  const select = async (apply: () => Promise<void>) => {
    if (isDisabled || pending.current) return;
    pending.current = true;
    setIsPending(true);
    setFailed(false);
    try {
      await apply();
    } catch {
      setFailed(true);
    } finally {
      pending.current = false;
      setIsPending(false);
    }
  };
  const modelItem = ({ profile, channel }: (typeof profiles)[number], model: ChatModelOption) => {
    const isSelected =
      !followDefault?.active &&
      settings.activeProfileId === profile.profileId &&
      settings.offeringId === model.offeringId;
    return (
      <DropdownMenu.Item
        className="chat-model-menu-item"
        data-offering-id={model.offeringId}
        data-selected={isSelected}
        disabled={isDisabled || !canCallModelProfile(profile, channel, model.offeringId)}
        key={model.offeringId}
        onSelect={() => void select(() => onSelect(profile.profileId, model.offeringId))}
        title={model.apiModelId}
      >
        <ModelIcon model={model} size="var(--ui-icon-lg)" />
        <span className="chat-model-menu-item-label">{model.modelName}</span>
        {isSelected && <Check aria-hidden="true" className="size-icon-sm" />}
      </DropdownMenu.Item>
    );
  };

  return (
    <>
      <div className="chat-composer-model-selector">
        <DropdownMenu.Root>
          <DropdownMenu.Trigger asChild>
            <button
              aria-label={`${t('chat.selectModel')}: ${followDefault ? label : (selected?.modelName ?? active?.name ?? t('chat.selectModel'))}`}
              className="chat-composer-model-trigger"
              disabled={isDisabled}
              title={selected?.apiModelId ?? active?.name ?? t('chat.selectModel')}
              type="button"
            >
              {selected ? (
                <ModelIcon model={selected} size="var(--ui-icon-md)" />
              ) : activeVendor ? (
                <ModelVendorIcon
                  iconUrl={active?.iconUrl ?? activeVendor.iconUrl}
                  size="var(--ui-icon-md)"
                  vendorId={activeVendor.vendorId}
                />
              ) : (
                <ScrapbookIcon
                  name="models"
                  fallback={PackagePlus}
                  aria-hidden="true"
                  className="size-icon-md"
                />
              )}
              <span className="chat-composer-model-trigger-label">{label}</span>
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
              {followDefault && (
                <DropdownMenu.Item
                  className="chat-model-menu-action"
                  disabled={isDisabled}
                  onSelect={() => void select(followDefault.select)}
                >
                  <span>{t('chat.team.replyModelDefault')}</span>
                  {followDefault.active && <Check aria-hidden="true" className="size-icon-sm" />}
                </DropdownMenu.Item>
              )}
              <div className="chat-model-menu-list">
                {profiles.map((entry) => {
                  const { profile, channel, vendor, models } = entry;
                  const label = channel?.name ?? vendor?.name ?? profile.name;
                  if (followDefault)
                    return (
                      models.length > 0 && (
                        <DropdownMenu.Group
                          key={profile.profileId}
                          data-profile-id={profile.profileId}
                        >
                          <DropdownMenu.Label className="chat-model-menu-profile-name px-2 pt-2 pb-1">
                            {profile.name === label ? label : `${label} · ${profile.name}`}
                          </DropdownMenu.Label>
                          {models.map((model) => modelItem(entry, model))}
                        </DropdownMenu.Group>
                      )
                    );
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
                          iconUrl={profile.iconUrl ?? vendor?.iconUrl}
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
                            {models.map((model) => modelItem(entry, model))}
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
                <ScrapbookIcon
                  name="models"
                  fallback={PackagePlus}
                  aria-hidden="true"
                  className="size-icon-md"
                />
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
