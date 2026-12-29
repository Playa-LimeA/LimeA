import { ChevronRight } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { ModelServiceProfile, ModelServiceVendor } from '../../../../shared/contracts/chat';
import { Button } from '../../components/ui/button';
import { ModelVendorIcon } from '../../components/model-vendor-icon';

interface ModelServicePickerProps {
  vendors: ModelServiceVendor[];
  onChoose: (vendor: ModelServiceVendor) => void;
}

export function ModelServicePicker({ vendors, onChoose }: ModelServicePickerProps) {
  const { t } = useTranslation('shell');
  return (
    <section className="settings-service-picker">
      <h2 id="model-service-picker-title">{t('settings.chooseProvider')}</h2>
      <div
        aria-labelledby="model-service-picker-title"
        className="settings-vendor-grid"
        role="group"
      >
        {vendors.map((vendor) => {
          const single = vendor.channels.length === 1 ? vendor.channels[0] : undefined;
          return (
            <Button
              className="settings-vendor-card"
              data-vendor-id={vendor.vendorId}
              disabled={vendor.channels.every((channel) => channel.models.length === 0)}
              key={vendor.vendorId}
              onClick={() => onChoose(vendor)}
              variant="outline"
            >
              <ModelVendorIcon vendorId={vendor.vendorId} size="var(--ui-icon-brand)" />
              <span className="settings-channel-card-copy">
                <span>{vendor.name}</span>
                <small>
                  {single
                    ? t('settings.availableModels', { count: single.models.length })
                    : t('settings.channelCount', { count: vendor.channels.length })}
                </small>
              </span>
              <ChevronRight aria-hidden="true" className="settings-vendor-chevron size-icon-md" />
            </Button>
          );
        })}
      </div>
    </section>
  );
}

interface ModelChannelPickerProps {
  vendor: ModelServiceVendor;
  profiles: ModelServiceProfile[];
  onChoose: (providerId: string) => void;
}

export function ModelChannelPicker({ vendor, profiles, onChoose }: ModelChannelPickerProps) {
  const { t } = useTranslation('shell');
  const channelLabel = ({ providerId, name }: ModelServiceVendor['channels'][number]) => {
    if (providerId === 'opencode') return t('settings.payAsYouGoChannel', { name });
    if (providerId === 'opencode-go') return t('settings.subscriptionChannel', { name });
    return name;
  };
  return (
    <section className="settings-service-picker settings-channel-picker">
      <h2 id="model-channel-picker-title">{t('settings.chooseChannel')}</h2>
      <p>{t('settings.channelsDescription')}</p>
      <div
        aria-labelledby="model-channel-picker-title"
        className="settings-channel-grid"
        role="group"
      >
        {vendor.channels.map((channel) => {
          const existing = profiles.filter(
            (profile) => profile.providerId === channel.providerId,
          ).length;
          return (
            <Button
              className="settings-channel-card"
              data-provider-id={channel.providerId}
              disabled={channel.models.length === 0}
              key={channel.providerId}
              onClick={() => onChoose(channel.providerId)}
              variant="outline"
            >
              <ModelVendorIcon vendorId={vendor.vendorId} size="var(--ui-icon-xl)" />
              <span className="settings-channel-card-copy">
                <span>{channelLabel(channel)}</span>
                <small>
                  {[
                    t('settings.availableModels', { count: channel.models.length }),
                    !channel.runnable && t('settings.callingPending'),
                    existing > 0 && t('settings.existingProfiles', { count: existing }),
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </small>
              </span>
              <ChevronRight aria-hidden="true" className="settings-vendor-chevron size-icon-md" />
            </Button>
          );
        })}
      </div>
    </section>
  );
}
