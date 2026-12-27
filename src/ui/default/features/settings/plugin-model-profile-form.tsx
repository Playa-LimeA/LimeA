import { ScrapbookIcon } from '../../components/scrapbook-icon';
import { useMemo, useState } from 'react';
import { Image, List, RefreshCw, Search } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { ModelServiceChannel, ModelServiceProfile } from '../../../../shared/contracts/chat';
import { formatContextTokens } from '../../../../shared/models/model-metadata';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { ModelVendorIcon } from '../../components/model-vendor-icon';
import { ModelIcon } from '../../components/model-icon';
import { indexModels } from './model-channel-index';
import { modelDisplayName } from './model-profile-draft';

interface PluginModelProfileFormProps {
  channel: ModelServiceChannel;
  vendorId: string;
  profile: ModelServiceProfile;
  isActive: boolean;
  isSaving: boolean;
  onRefresh?: () => Promise<void>;
  onSaveDefaultModel: (offeringId: string) => Promise<void>;
  onSaved: () => void;
}

export function PluginModelProfileForm({
  channel,
  vendorId,
  profile,
  isActive,
  isSaving,
  onRefresh,
  onSaveDefaultModel,
  onSaved,
}: PluginModelProfileFormProps) {
  const { t, i18n } = useTranslation('shell');
  const [selectedOfferingId, setSelectedOfferingId] = useState(profile.defaultOfferingId);
  const [query, setQuery] = useState('');
  const [failed, setFailed] = useState(false);
  const catalog = useMemo(() => indexModels(channel), [channel]);

  const effectiveSelected = profile.models.some((item) => item.offeringId === selectedOfferingId)
    ? selectedOfferingId
    : profile.defaultOfferingId || profile.models[0]?.offeringId || '';

  const normalizedQuery = query.trim().toLowerCase();
  const filteredModels = useMemo(() => {
    if (!normalizedQuery) return profile.models;
    return profile.models.filter((item) => {
      const model = catalog.get(item.offeringId);
      const name = modelDisplayName(item.offeringId, channel.providerId, model).toLowerCase();
      const apiId = (model?.apiModelId ?? '').toLowerCase();
      const family = (model?.modelFamily ?? '').toLowerCase();
      return (
        name.includes(normalizedQuery) ||
        apiId.includes(normalizedQuery) ||
        family.includes(normalizedQuery)
      );
    });
  }, [catalog, channel.providerId, normalizedQuery, profile.models]);

  const canSave =
    !isSaving &&
    profile.connectionStatus === 'ready' &&
    Boolean(effectiveSelected) &&
    profile.models.some((item) => item.offeringId === effectiveSelected);

  const save = async () => {
    if (!canSave) return;
    setFailed(false);
    try {
      await onSaveDefaultModel(effectiveSelected);
      onSaved();
    } catch {
      setFailed(true);
    }
  };

  return (
    <form
      aria-label={t('settings.profileSettings')}
      className="settings-model-detail"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <header className="settings-model-detail-header">
        <div className="settings-profile-title-icon">
          <ModelVendorIcon
            iconUrl={profile.iconUrl ?? channel.iconUrl}
            size="var(--ui-icon-xl)"
            vendorId={vendorId}
          />
        </div>
        <div className="settings-profile-title-copy">
          <h1 id="model-settings-heading">{profile.name}</h1>
          <p>
            {profile.baseURL ? `${profile.baseURL} · ` : ''}
            {t('settings.availableModels', { count: profile.models.length })}
          </p>
        </div>
        {isActive && profile.connectionStatus === 'ready' && (
          <span className="settings-profile-badge">{t('settings.currentConnection')}</span>
        )}
        {profile.connectionStatus && profile.connectionStatus !== 'ready' && (
          <span className="settings-status is-warning">
            {profile.connectionStatus === 'loading'
              ? t('settings.pluginGatewayDetecting')
              : (profile.connectionReason ?? t('settings.pluginGatewayOffline'))}
          </span>
        )}
        {onRefresh && (
          <Button
            disabled={isSaving}
            onClick={() => void onRefresh()}
            size="xs"
            type="button"
            variant="outline"
          >
            <ScrapbookIcon name="retry-reply" fallback={RefreshCw} className="size-icon-sm" />
            {t('settings.refreshPluginModels')}
          </Button>
        )}
      </header>

      <fieldset className="settings-model-detail-fieldset" disabled={isSaving}>
        <div className="settings-profile-sections">
          <section className="settings-profile-section">
            <div className="settings-section-heading">
              <ScrapbookIcon name="models" fallback={List} className="size-icon-sm" />
              <h2>{t('settings.defaultModel')}</h2>
            </div>
            <p className="settings-select-vendor-hint">{t('settings.pluginProfileDescription')}</p>
            {profile.models.length > 6 && (
              <div style={{ position: 'relative', marginBottom: '0.75rem' }}>
                <ScrapbookIcon
                  name="search-content"
                  fallback={Search}
                  className="size-icon-sm"
                  style={{
                    position: 'absolute',
                    left: '0.75rem',
                    top: '50%',
                    transform: 'translateY(-50%)',
                    opacity: 0.6,
                    pointerEvents: 'none',
                  }}
                />
                <Input
                  aria-label={t('settings.pluginModelsSearchLabel')}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder={t('settings.pluginModelsSearchPlaceholder')}
                  style={{ paddingLeft: '2.25rem' }}
                  type="search"
                  value={query}
                />
              </div>
            )}
            <div className="settings-profile-model-list">
              {filteredModels.length === 0 ? (
                <p className="settings-select-vendor-hint">
                  {profile.models.length === 0
                    ? t('settings.pluginModelsEmptyDetail')
                    : t('settings.pluginModelsNoMatch')}
                </p>
              ) : (
                filteredModels.map((item) => {
                  const model = catalog.get(item.offeringId);
                  const modelName = modelDisplayName(item.offeringId, channel.providerId, model);
                  const apiModelId = model?.apiModelId;
                  const contextWindow = model?.contextWindow;
                  const isDefault = item.offeringId === effectiveSelected;
                  return (
                    <div
                      className="settings-profile-model-row"
                      data-default={isDefault}
                      data-offering-id={item.offeringId}
                      key={item.offeringId}
                    >
                      <div className="settings-model-row-heading">
                        <label
                          className="settings-model-radio"
                          title={apiModelId ?? item.offeringId}
                        >
                          <input
                            aria-label={`${t('settings.setDefaultModel')} ${modelName}`}
                            checked={isDefault}
                            name="plugin-profile-default-model"
                            onChange={() => {
                              setFailed(false);
                              setSelectedOfferingId(item.offeringId);
                            }}
                            type="radio"
                          />
                          <ModelIcon model={model} size="var(--ui-icon-md)" />
                          <span className="settings-model-copy">
                            <span className="settings-model-name">{modelName}</span>
                            {apiModelId && apiModelId !== modelName && <small>{apiModelId}</small>}
                          </span>
                        </label>
                        {model?.supportsVision && (
                          <span
                            aria-label={t('settings.visionSupported')}
                            className="settings-model-vision"
                            title={t('settings.visionSupported')}
                          >
                            <Image aria-hidden="true" className="size-icon-sm" />
                          </span>
                        )}
                        {contextWindow != null && (
                          <span
                            className="settings-model-context"
                            title={`${t('settings.contextWindow')}: ${new Intl.NumberFormat(i18n.resolvedLanguage).format(contextWindow)}`}
                          >
                            {formatContextTokens(contextWindow)}
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </section>

          <footer className="settings-profile-section settings-profile-footer">
            {failed && (
              <div className="model-form-error" role="alert">
                {t('chat.modelSettingError')}
              </div>
            )}
            <div className="model-form-actions">
              <Button disabled={!canSave} type="submit">
                {isSaving ? t('chat.savingModelSettings') : t('chat.saveModelSettings')}
              </Button>
            </div>
          </footer>
        </div>
      </fieldset>
    </form>
  );
}
