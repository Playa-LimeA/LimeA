import { supportsNativeWebSearch } from '../../../../shared/models/native-web-search';
import { useRef, useState } from 'react';
import {
  Cpu,
  Eye,
  EyeOff,
  Image,
  KeyRound,
  List,
  Pencil,
  Plus,
  RotateCcw,
  Wrench,
  X,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type {
  ModelApiProtocol,
  ModelProfileModel,
  ModelServiceChannel,
  ModelServiceProfile,
  SaveModelSettingsInput,
} from '../../../../shared/contracts/chat';
import {
  effectiveInputSupport,
  formatContextTokens,
  modelMetadataSchema,
} from '../../../../shared/models/model-metadata';
import { getModelEndpoint } from '../../../../shared/models/model-endpoint';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { ModelVendorIcon } from '../../components/model-vendor-icon';
import { ModelIcon } from '../../components/model-icon';
import { ModelProtocolSelector } from './model-protocol-selector';
import { ModelParametersDialog } from './model-parameters-dialog';
import { ModelPickerDialog } from './model-picker-dialog';

export interface ModelProfileDraft {
  name: string;
  protocol: ModelApiProtocol;
  defaultOfferingId: string;
  models: ModelProfileModel[];
  apiKey: string;
  baseURL: string;
}

function endpointPreview(baseURL: string, protocol: ModelApiProtocol): string {
  if (!baseURL.trim()) return '';
  try {
    const url = new URL(baseURL.trim());
    if (
      !['https:', 'http:'].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    )
      return '';
    const base = url.href.replace(/\/+$/, '');
    const path =
      protocol === 'anthropic'
        ? '/messages'
        : protocol === 'responses'
          ? '/responses'
          : '/chat/completions';
    return base + path;
  } catch {
    return '';
  }
}

export function ModelProfileForm({
  channel,
  vendorId,
  profile,
  draft,
  isSaving,
  isActive,
  makeActive,
  onDraftChange,
  onSave,
  onSaved,
}: {
  channel: ModelServiceChannel;
  vendorId: string;
  profile: ModelServiceProfile | undefined;
  draft: ModelProfileDraft;
  isSaving: boolean;
  isActive: boolean;
  makeActive: boolean;
  onDraftChange: (draft: ModelProfileDraft) => void;
  onSave: (input: SaveModelSettingsInput) => Promise<void>;
  onSaved: () => void;
}) {
  const { t, i18n } = useTranslation('shell');
  const [showKey, setShowKey] = useState(false);
  const [addingModels, setAddingModels] = useState(false);
  const [editingModel, setEditingModel] = useState<string | null>(null);
  const editButton = useRef<HTMLButtonElement | null>(null);
  const addModelsButton = useRef<HTMLButtonElement | null>(null);
  const [feedback, setFeedback] = useState<
    | 'api-key-required'
    | 'models-required'
    | 'invalid-model-parameters'
    | 'output-limit-exceeded'
    | 'secure-storage-unavailable'
    | 'failed'
    | null
  >(null);
  const presetBaseURL = channel.protocolBaseURLs[draft.protocol] ?? '';
  const modelOrder = new Map(channel.models.map((model, index) => [model.offeringId, index]));
  const orderedModels = draft.models.toSorted(
    (left, right) =>
      (modelOrder.get(left.offeringId) ?? channel.models.length) -
      (modelOrder.get(right.offeringId) ?? channel.models.length),
  );
  const canCall =
    channel.runnableProtocols.includes(draft.protocol) && Boolean(getModelEndpoint(draft, channel));
  const preview = endpointPreview(draft.baseURL.trim() || presetBaseURL, draft.protocol);
  const selectProtocol = (protocol: ModelApiProtocol) => {
    const currentURL = draft.baseURL.trim().replace(/\/+$/, '');
    const isPreset = Object.values(channel.protocolBaseURLs).some(
      (value) => value.replace(/\/+$/, '') === currentURL,
    );
    setFeedback(null);
    onDraftChange({
      ...draft,
      protocol,
      baseURL: !currentURL || isPreset ? (channel.protocolBaseURLs[protocol] ?? '') : draft.baseURL,
    });
  };
  const changeModels = (models: ModelProfileModel[]) =>
    onDraftChange({
      ...draft,
      models,
      defaultOfferingId: models.some((model) => model.offeringId === draft.defaultOfferingId)
        ? draft.defaultOfferingId
        : (models[0]?.offeringId ?? ''),
    });
  const save = async () => {
    if (isSaving) return;
    if (
      !draft.models.length ||
      !draft.models.some((model) => model.offeringId === draft.defaultOfferingId)
    ) {
      setFeedback('models-required');
      return;
    }
    const invalidModel = draft.models.find(
      ({ settings, metadata }) =>
        (settings.maxOutputTokens !== undefined &&
          (!Number.isSafeInteger(settings.maxOutputTokens) || settings.maxOutputTokens <= 0)) ||
        (settings.temperature !== undefined &&
          (!Number.isFinite(settings.temperature) ||
            settings.temperature < 0 ||
            settings.temperature > 2)) ||
        (metadata !== undefined && !modelMetadataSchema.safeParse(metadata).success),
    );
    if (invalidModel) {
      setEditingModel(invalidModel.offeringId);
      setFeedback('invalid-model-parameters');
      return;
    }
    const outputLimitModel = draft.models.find((selected) => {
      const model = channel.models.find(
        (candidate) => candidate.offeringId === selected.offeringId,
      );
      return (
        selected.settings.maxOutputTokens !== undefined &&
        model?.maxOutputTokens != null &&
        selected.settings.maxOutputTokens > model.maxOutputTokens
      );
    });
    if (outputLimitModel) {
      setEditingModel(outputLimitModel.offeringId);
      setFeedback('output-limit-exceeded');
      return;
    }
    if (!draft.apiKey.trim() && !profile) {
      setFeedback('api-key-required');
      return;
    }
    setFeedback(null);
    try {
      await onSave({
        ...(profile ? { profileId: profile.profileId } : {}),
        providerId: channel.providerId,
        protocol: draft.protocol,
        name: draft.name.trim() || channel.name,
        defaultOfferingId: draft.defaultOfferingId,
        models: draft.models,
        apiKey: draft.apiKey.trim(),
        ...(draft.baseURL.trim() ? { baseURL: draft.baseURL.trim() } : {}),
        makeActive: makeActive && canCall,
      });
      onDraftChange({ ...draft, apiKey: '' });
      setShowKey(false);
      onSaved();
    } catch (cause) {
      const code = cause && typeof cause === 'object' && 'code' in cause ? cause.code : undefined;
      setFeedback(
        code === 'api-key-required' || code === 'secure-storage-unavailable' ? code : 'failed',
      );
    }
  };
  const editingModelItem = draft.models.find((model) => model.offeringId === editingModel);
  const editingCatalogModel = channel.models.find((model) => model.offeringId === editingModel);
  const parameterDialogOpen = Boolean(editingModelItem);
  const parameterError =
    parameterDialogOpen &&
    (feedback === 'invalid-model-parameters' || feedback === 'output-limit-exceeded')
      ? feedback
      : null;
  return (
    <form
      aria-label={t('settings.profileSettings')}
      className="settings-model-detail"
      onChange={() => setFeedback(null)}
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <header className="settings-model-detail-header">
        <div className="settings-profile-title-icon">
          <ModelVendorIcon vendorId={vendorId} size="var(--ui-icon-xl)" />
        </div>
        <div className="settings-profile-title-copy">
          <h1 id="model-settings-heading">{draft.name.trim() || channel.name}</h1>
          <p>{t('settings.profileEditorDescription')}</p>
        </div>
        {isActive && canCall ? (
          <span className="settings-profile-badge">{t('settings.currentConnection')}</span>
        ) : (
          !canCall && (
            <span className="settings-profile-pending-badge">{t('settings.endpointRequired')}</span>
          )
        )}
      </header>
      <fieldset className="model-form" disabled={isSaving}>
        <div className="settings-profile-sections">
          <section className="settings-profile-section" aria-labelledby="profile-identity-heading">
            <header className="settings-profile-section-heading">
              <h3 id="profile-identity-heading">
                <Cpu aria-hidden="true" className="size-icon-md" />
                {t('settings.providerAndProfile')}
              </h3>
              <p>{t('settings.providerAndProfileDescription')}</p>
            </header>
            <div className="settings-profile-identity">
              <div className="model-form-field">
                <span className="settings-field-label" id="profile-provider-label">
                  {t('chat.provider')}
                </span>
                <div aria-labelledby="profile-provider-label" className="settings-provider-value">
                  <ModelVendorIcon vendorId={vendorId} size="var(--ui-icon-lg)" />
                  <span title={channel.name}>{channel.name}</span>
                </div>
              </div>
              <div className="model-form-field">
                <label htmlFor="model-service-name">{t('settings.modelProfileName')}</label>
                <Input
                  id="model-service-name"
                  maxLength={100}
                  onChange={(event) => onDraftChange({ ...draft, name: event.currentTarget.value })}
                  value={draft.name}
                />
              </div>
            </div>
          </section>
          <section
            className="settings-profile-section"
            aria-labelledby="profile-connection-heading"
          >
            <header className="settings-profile-section-heading">
              <h3 id="profile-connection-heading">
                <Wrench aria-hidden="true" className="size-icon-md" />
                {t('settings.connectionSettings')}
              </h3>
              <p>{t('settings.connectionDescription')}</p>
            </header>
            <div className="settings-profile-fields">
              <div className="model-form-field">
                <label htmlFor="model-api-key">{t('chat.apiKey')}</label>
                <div className="settings-key-input">
                  <Input
                    aria-describedby="model-key-hint"
                    aria-invalid={feedback === 'api-key-required'}
                    autoComplete="new-password"
                    id="model-api-key"
                    maxLength={4096}
                    onChange={(event) =>
                      onDraftChange({ ...draft, apiKey: event.currentTarget.value })
                    }
                    placeholder={profile ? t('chat.apiKeyKeep') : t('chat.apiKeyPlaceholder')}
                    type={showKey ? 'text' : 'password'}
                    value={draft.apiKey}
                  />
                  <Button
                    aria-label={t(showKey ? 'settings.hideKey' : 'settings.showKey')}
                    aria-pressed={showKey}
                    onClick={() => setShowKey(!showKey)}
                    size="icon-sm"
                    type="button"
                    variant="ghost"
                  >
                    {showKey ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
                  </Button>
                </div>
                <span className="model-form-hint" id="model-key-hint">
                  {profile ? t('chat.apiKeyKeep') : t('settings.sharedKeyHint')}
                </span>
              </div>
              <div className="model-form-field">
                <label htmlFor="model-base-url">{t('chat.baseURL')}</label>
                <div className="settings-url-input">
                  <Input
                    aria-describedby="model-url-hint"
                    autoComplete="url"
                    id="model-base-url"
                    maxLength={2048}
                    onChange={(event) =>
                      onDraftChange({ ...draft, baseURL: event.currentTarget.value })
                    }
                    placeholder={presetBaseURL || t('settings.endpointInputPlaceholder')}
                    type="url"
                    value={draft.baseURL}
                  />
                  <Button
                    aria-label={t('settings.resetBaseURL')}
                    className="settings-url-reset"
                    disabled={!presetBaseURL}
                    onClick={() => onDraftChange({ ...draft, baseURL: presetBaseURL })}
                    size="icon-sm"
                    title={t('settings.resetBaseURL')}
                    type="button"
                    variant="ghost"
                  >
                    <RotateCcw aria-hidden="true" className="size-icon-sm" />
                  </Button>
                </div>
                <span className="model-form-hint settings-endpoint-preview" id="model-url-hint">
                  {preview ? (
                    <>
                      {t('settings.endpointPreview')}: <code>{preview}</code>
                    </>
                  ) : (
                    t(presetBaseURL ? 'chat.baseURLPlaceholder' : 'settings.endpointPresetMissing')
                  )}
                </span>
              </div>
              <div className="model-form-field">
                <span className="settings-field-label">{t('settings.apiProtocol')}</span>
                <ModelProtocolSelector onChange={selectProtocol} value={draft.protocol} />
                <span className="model-form-hint">{t('settings.protocolHint')}</span>
              </div>
            </div>
          </section>
          <section
            className="settings-profile-section settings-profile-models"
            aria-labelledby="profile-models-heading"
          >
            <header className="settings-profile-section-heading">
              <h3 id="profile-models-heading">
                <List aria-hidden="true" className="size-icon-md" />
                {t('settings.profileModels')}
                <span>{draft.models.length}</span>
              </h3>
              <p>{t('settings.profileModelsHint')}</p>
            </header>
            <div className="settings-profile-model-list">
              {draft.models.length === 0 ? (
                <p className="settings-select-vendor-hint">{t('settings.modelsRequired')}</p>
              ) : (
                orderedModels.map((item) => {
                  const model = channel.models.find(
                    (candidate) => candidate.offeringId === item.offeringId,
                  );
                  const modelName = model?.modelName ?? item.offeringId;
                  const contextWindow = item.metadata?.contextWindow ?? model?.contextWindow;
                  const isDefault = item.offeringId === draft.defaultOfferingId;
                  const expanded = editingModel === item.offeringId;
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
                          title={model?.apiModelId ?? item.offeringId}
                        >
                          <input
                            aria-label={t('settings.setDefaultModel') + ' ' + modelName}
                            checked={isDefault}
                            name="profile-default-model"
                            onChange={() =>
                              onDraftChange({ ...draft, defaultOfferingId: item.offeringId })
                            }
                            type="radio"
                          />
                          <ModelIcon model={model} size="var(--ui-icon-md)" />
                          <span className="settings-model-name">
                            {model?.apiModelId ?? item.offeringId}
                          </span>
                        </label>
                        {isDefault && (
                          <span className="settings-model-default-tag">
                            {t('settings.defaultModel')}
                          </span>
                        )}
                        {model &&
                          effectiveInputSupport(model, item.metadata, 'image') === 'supported' && (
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
                            title={
                              t('settings.contextWindow') +
                              ': ' +
                              new Intl.NumberFormat(i18n.resolvedLanguage).format(contextWindow)
                            }
                          >
                            {formatContextTokens(contextWindow)}
                          </span>
                        )}
                        <Button
                          aria-expanded={expanded}
                          aria-haspopup="dialog"
                          aria-label={t('settings.modelParameters') + ' ' + modelName}
                          className="settings-model-edit"
                          onClick={(event) => {
                            editButton.current = event.currentTarget;
                            setFeedback(null);
                            setEditingModel(expanded ? null : item.offeringId);
                          }}
                          size="icon-xs"
                          title={t('settings.modelParameters')}
                          type="button"
                          variant="ghost"
                        >
                          <Pencil aria-hidden="true" className="size-icon-sm" />
                        </Button>
                        <Button
                          aria-label={t('settings.removeModel') + ' ' + modelName}
                          disabled={draft.models.length <= 1}
                          onClick={() =>
                            changeModels(
                              draft.models.filter(
                                (selected) => selected.offeringId !== item.offeringId,
                              ),
                            )
                          }
                          size="icon-xs"
                          title={t('settings.removeModel')}
                          type="button"
                          variant="ghost"
                        >
                          <X aria-hidden="true" className="size-icon-sm" />
                        </Button>
                      </div>
                    </div>
                  );
                })
              )}
              <Button
                aria-expanded={addingModels}
                aria-haspopup="dialog"
                className="settings-model-list-add"
                onClick={() => setAddingModels(true)}
                ref={addModelsButton}
                size="sm"
                type="button"
                variant="ghost"
              >
                <Plus aria-hidden="true" className="size-icon-sm" />
                {t('settings.addModels')}
              </Button>
            </div>
          </section>
          <footer className="settings-profile-section settings-profile-footer">
            {!canCall && (
              <p className="settings-calling-pending" role="status">
                {t(
                  isActive
                    ? 'settings.protocolChangeDeactivates'
                    : 'settings.protocolCallingPending',
                )}
              </p>
            )}
            <div className="settings-key-note">
              <KeyRound aria-hidden="true" className="size-icon-sm" />
              <p>{t('settings.keyStorageHint')}</p>
            </div>
            {feedback && !parameterError && (
              <div className="model-form-error" role="alert">
                {t(
                  feedback === 'api-key-required'
                    ? 'chat.apiKeyRequired'
                    : feedback === 'models-required'
                      ? 'settings.modelsRequired'
                      : feedback === 'invalid-model-parameters'
                        ? 'settings.invalidModelParameters'
                        : feedback === 'output-limit-exceeded'
                          ? 'settings.outputLimitExceeded'
                          : feedback === 'secure-storage-unavailable'
                            ? 'chat.secureStorageUnavailable'
                            : 'chat.modelSettingError',
                )}
              </div>
            )}
            <div className="model-form-actions">
              <Button disabled={isSaving} type="submit">
                {isSaving ? t('chat.savingModelSettings') : t('chat.saveModelSettings')}
              </Button>
            </div>
          </footer>
        </div>
      </fieldset>
      {editingModelItem && (
        <ModelParametersDialog
          key={editingModelItem.offeringId}
          catalog={editingCatalogModel}
          disabled={isSaving}
          item={editingModelItem}
          protocol={draft.protocol}
          nativeSearchAvailable={supportsNativeWebSearch({
            providerId: channel.providerId,
            apiModelId: editingCatalogModel?.apiModelId ?? '',
            protocol: draft.protocol,
            endpoint: getModelEndpoint(draft, channel),
            officialEndpoint: channel.protocolBaseURLs.responses,
          })}
          onApply={(value) => {
            setFeedback(null);
            changeModels(
              draft.models.map((model) => (model.offeringId === value.offeringId ? value : model)),
            );
          }}
          onClose={() => setEditingModel(null)}
          onReturnFocus={() => editButton.current?.focus()}
        />
      )}
      {addingModels && (
        <ModelPickerDialog
          disabled={isSaving}
          models={channel.models}
          selectedModels={draft.models}
          onApply={(models) => {
            setFeedback(null);
            changeModels(models);
          }}
          onClose={() => setAddingModels(false)}
          onReturnFocus={() => addModelsButton.current?.focus()}
        />
      )}
    </form>
  );
}
