import { ChevronRight } from 'lucide-react';
import { useEffect, useRef } from 'react';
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
export function ModelServicePicker(props: ModelServicePickerProps) {
  const { t } = useTranslation('shell');
  const manualVendors = props.vendors.filter((vendor) => vendor.source !== 'plugin');
  return (
    <div className="settings-service-picker">
      <VendorGroup
        {...props}
        title={t('settings.chooseVendor')}
        vendors={manualVendors.filter((v) => !v.aggregator)}
      />
      <VendorGroup
        {...props}
        title={t('settings.modelAggregators')}
        vendors={manualVendors.filter((v) => v.aggregator)}
      />
    </div>
  );
}

function VendorGroup({
  title,
  vendors,
  profiles,
  vendorId,
  onVendorChange,
  onChannelChoose,
}: ModelServicePickerProps & { title: string }) {
  const { t } = useTranslation('shell');
  const selectedVendor = vendors.find((vendor) => vendor.vendorId === vendorId);
  const picker = useRef<HTMLElement>(null);
  useEffect(() => {
    picker.current?.scrollIntoView({ block: 'nearest' });
  }, [selectedVendor?.vendorId]);
  if (!vendors.length) return null;
  const profileCount = (providerId: string) =>
    profiles.filter((profile) => profile.providerId === providerId).length;
  const channelLabel = ({ providerId, name }: ModelServiceVendor['channels'][number]) => {
    if (providerId === 'opencode') return t('settings.payAsYouGoChannel', { name });
    if (providerId === 'opencode-go') return t('settings.subscriptionChannel', { name });
    return name;
  };
  return (
    <section className="settings-vendor-group">
      <h2>{title}</h2>
      <div aria-label={title} className="settings-vendor-grid" role="group">
        {vendors.map((vendor) => {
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
                {single && vendor.aggregator && (
                  <small>{t('settings.availableModels', { count: single.models.length })}</small>
                )}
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
        <section className="settings-channel-picker" ref={picker}>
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
    </section>
  );
}
