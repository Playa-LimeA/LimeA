import { ScrapbookIcon } from '../../components/scrapbook-icon';
import { canAttemptNativeWebSearch } from '../../../../shared/models/native-web-search';
import { useMemo, useRef, useState } from 'react';
import {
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
  ModelServiceChannel,
  ModelServiceProfile,
  SaveModelSettingsInput,
} from '../../../../shared/contracts/chat';
import {
  effectiveInputSupport,
  formatContextTokens,
} from '../../../../shared/models/model-metadata';
import { getModelEndpoint } from '../../../../shared/models/model-endpoint';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { ModelVendorIcon } from '../../components/model-vendor-icon';
import { ModelIcon } from '../../components/model-icon';
import { indexModels } from './model-channel-index';
import { ModelProtocolSelector } from './model-protocol-selector';
import { ModelParametersDialog } from './model-parameters-dialog';
import { ModelPickerDialog } from './model-picker-dialog';
import {
  endpointPreview,
  modelDisplayName,
  orderProfileModels,
  replaceDraftModels,
  switchDraftProtocol,
  validateProfileDraft,
  type ModelProfileDraft,
} from './model-profile-draft';

type Feedback =
  | 'api-key-required'
  | 'models-required'
  | 'invalid-model-parameters'
  | 'output-limit-exceeded'
  | 'secure-storage-unavailable'
  | 'failed';

const feedbackMessages = {
  'api-key-required': 'chat.apiKeyRequired',
  'models-required': 'settings.modelsRequired',
  'invalid-model-parameters': 'settings.invalidModelParameters',
  'output-limit-exceeded': 'settings.outputLimitExceeded',
  'secure-storage-unavailable': 'chat.secureStorageUnavailable',
  failed: 'chat.modelSettingError',
} as const satisfies Record<Feedback, string>;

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
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const catalog = useMemo(() => indexModels(channel), [channel]);
  const presetBaseURL = channel.protocolBaseURLs[draft.protocol] ?? '';
  const orderedModels = orderProfileModels(draft.models, channel.models);
  const canCall =
    channel.runnableProtocols.includes(draft.protocol) && Boolean(getModelEndpoint(draft, channel));
  const preview = endpointPreview(draft.baseURL.trim() || presetBaseURL, draft.protocol);
  const selectProtocol = (protocol: ModelApiProtocol) => {
    setFeedback(null);
    onDraftChange(switchDraftProtocol(draft, channel, protocol));
  };
  const save = async () => {
    if (isSaving) return;
    const issue = validateProfileDraft(draft, channel, Boolean(profile));
    if (issue) {
      if ('offeringId' in issue) setEditingModel(issue.offeringId);
      setFeedback(issue.code);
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
  const parameterError =
    editingModelItem &&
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
          {draft.name.trim() && draft.name.trim() !== channel.name && <p>{channel.name}</p>}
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
          <section
            className="settings-profile-section"
            aria-labelledby="profile-connection-heading"
          >
            <header className="settings-profile-section-heading">
              <h3 id="profile-connection-heading">
                <ScrapbookIcon name="tools" fallback={Wrench} />
                {t('settings.connectionSettings')}
              </h3>
            </header>
            <div className="settings-profile-fields">
              <div className="model-form-field">
                <label htmlFor="model-service-name">{t('settings.modelProfileName')}</label>
                <Input
                  id="model-service-name"
                  maxLength={100}
                  onChange={(event) => onDraftChange({ ...draft, name: event.currentTarget.value })}
                  placeholder={channel.name}
                  value={draft.name}
                />
              </div>
              <div className="model-form-field">
                <span className="settings-field-label">{t('settings.apiProtocol')}</span>
                <ModelProtocolSelector
                  onChange={selectProtocol}
                  presets={channel.protocolBaseURLs}
                  value={draft.protocol}
                />
                <span className="model-form-hint">{t('settings.protocolHint')}</span>
                {/* DeepSeek 的 Anthropic 接口按文件上传图片，附件图片会传到服务商的文件存储。 */}
                {channel.providerId === 'deepseek' && draft.protocol === 'anthropic' && (
                  <span className="model-form-hint">{t('settings.deepseekImageUpload')}</span>
                )}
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
                <span className="model-form-hint settings-key-note" id="model-key-hint">
                  <ScrapbookIcon name="api-key" fallback={KeyRound} className="size-icon-sm" />
                  {t('settings.keyStorageHint')}
                </span>
              </div>
            </div>
          </section>
          <section
            className="settings-profile-section settings-profile-models"
            aria-labelledby="profile-models-heading"
          >
            <header className="settings-profile-section-heading">
              <h3 id="profile-models-heading">
                <ScrapbookIcon name="models" fallback={List} />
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
                  const model = catalog.get(item.offeringId);
                  const modelName = modelDisplayName(item.offeringId, channel.providerId, model);
                  const apiModelId = model?.apiModelId;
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
                          title={apiModelId ?? item.offeringId}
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
                          <span className="settings-model-copy">
                            <span className="settings-model-name">{modelName}</span>
                            {apiModelId && apiModelId !== modelName && <small>{apiModelId}</small>}
                          </span>
                        </label>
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
                          <ScrapbookIcon
                            name="edit-file"
                            fallback={Pencil}
                            className="size-icon-sm"
                          />
                        </Button>
                        <Button
                          aria-label={t('settings.removeModel') + ' ' + modelName}
                          disabled={draft.models.length <= 1}
                          onClick={() =>
                            onDraftChange(
                              replaceDraftModels(
                                draft,
                                draft.models.filter(
                                  (selected) => selected.offeringId !== item.offeringId,
                                ),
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
            {feedback && !parameterError && (
              <div className="model-form-error" role="alert">
                {t(feedbackMessages[feedback])}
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
          catalog={catalog.get(editingModelItem.offeringId)}
          disabled={isSaving}
          item={editingModelItem}
          protocol={draft.protocol}
          nativeSearchProtocolAvailable={canAttemptNativeWebSearch(draft.protocol)}
          onApply={(value) => {
            setFeedback(null);
            onDraftChange(
              replaceDraftModels(
                draft,
                draft.models.map((model) =>
                  model.offeringId === value.offeringId ? value : model,
                ),
              ),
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
            onDraftChange(replaceDraftModels(draft, models));
          }}
          onClose={() => setAddingModels(false)}
          onReturnFocus={() => addModelsButton.current?.focus()}
        />
      )}
    </form>
  );
}
