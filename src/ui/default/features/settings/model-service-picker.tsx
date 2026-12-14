import { ChevronRight } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { ModelServiceProfile, ModelServiceVendor } from '../../../../shared/contracts/chat';
import { Button } from '../../components/ui/button';
import { ModelVendorIcon } from '../../components/model-vendor-icon';

interface ModelServicePickerProps {
  vendors: ModelServiceVendor[];
  profiles: ModelServiceProfile[];
  vendorId: string | null;
  onVendorChange: (vendorId: string) => void;
  onChannelChoose: (providerId: string) => void;
}

/** 只有一个渠道的厂商直接进入编辑；多渠道厂商在下方展开套餐与接口。 */
export function ModelServicePicker({
  vendors,
  profiles,
  vendorId,
  onVendorChange,
  onChannelChoose,
}: ModelServicePickerProps) {
  const { t } = useTranslation('shell');
  const manualVendors = vendors.filter((vendor) => vendor.source !== 'plugin');
  const selectedVendor = manualVendors.find((vendor) => vendor.vendorId === vendorId);
  const profileCount = (providerId: string) =>
    profiles.filter((profile) => profile.providerId === providerId).length;
  return (
    <div className="settings-service-picker">
      <h2>{t('settings.chooseVendor')}</h2>
      <div aria-label={t('settings.chooseVendor')} className="settings-vendor-grid" role="group">
        {manualVendors.map((vendor) => {
          const single = vendor.channels.length === 1 ? vendor.channels[0] : undefined;
          return (
            <Button
              aria-pressed={single ? undefined : vendor.vendorId === vendorId}
              className="settings-vendor-card"
              data-vendor-id={vendor.vendorId}
              disabled={vendor.channels.every((channel) => channel.models.length === 0)}
              key={vendor.vendorId}
              onClick={() =>
                single ? onChannelChoose(single.providerId) : onVendorChange(vendor.vendorId)
              }
              variant="outline"
            >
              <ModelVendorIcon vendorId={vendor.vendorId} size="var(--ui-icon-brand)" />
              <span className="settings-channel-card-copy">
                <span>{vendor.name}</span>
                {!single && (
                  <small>{t('settings.channelCount', { count: vendor.channels.length })}</small>
                )}
              </span>
              {single && (
                <ChevronRight aria-hidden="true" className="settings-vendor-chevron size-icon-md" />
              )}
            </Button>
          );
        })}
      </div>
      {selectedVendor && selectedVendor.channels.length > 1 && (
        <section className="settings-channel-picker">
          <h2>{t('settings.chooseChannel')}</h2>
          <p>{t('settings.channelsDescription')}</p>
          <div
            aria-label={t('settings.chooseChannel')}
            className="settings-channel-grid"
            role="group"
          >
            {selectedVendor.channels.map((channel) => {
              const existing = profileCount(channel.providerId);
              return (
                <Button
                  className="settings-channel-card"
                  data-provider-id={channel.providerId}
                  disabled={channel.models.length === 0}
                  key={channel.providerId}
                  onClick={() => onChannelChoose(channel.providerId)}
                  variant="outline"
                >
                  <ModelVendorIcon vendorId={selectedVendor.vendorId} size="var(--ui-icon-xl)" />
                  <span className="settings-channel-card-copy">
                    <span>{channel.name}</span>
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
                  <ChevronRight
                    aria-hidden="true"
                    className="settings-vendor-chevron size-icon-md"
                  />
                </Button>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}
