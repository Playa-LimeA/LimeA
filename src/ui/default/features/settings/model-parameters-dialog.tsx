import { useId, useState } from 'react';
import {
  AudioLines,
  Braces,
  FileText,
  Globe,
  Image,
  RotateCcw,
  Type,
  Video,
  X,
  type LucideIcon,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type {
  ChatModelOption,
  ModelApiProtocol,
  ModelCapabilitySupport,
  ModelMetadataOverrides,
  ModelProfileModel,
  ModelReasoningOverride,
} from '../../../../shared/contracts/chat';
import {
  formatContextTokens,
  inputModalities,
  normalizeModelMetadata,
  normalizeReasoningOverride,
  previewReasoningPatch,
  reasoningMappings,
  reasoningOverrideSchema,
} from '../../../../shared/models/model-metadata';
import { Button } from '../../components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../components/ui/dialog';
import { Input } from '../../components/ui/input';
import { Select } from '../../components/ui/select';
import { Switch } from '../../components/ui/switch';

type ErrorKey =
  | 'invalidModelParameters'
  | 'outputLimitExceeded'
  | 'invalidContextWindow'
  | 'invalidReasoningLevels'
  | 'invalidReasoningPatch'
  | 'invalidReasoningProtocol';
const splitLevels = (value: string) =>
  value
    .split(',')
    .map((level) => level.trim())
    .filter(Boolean);
const modalityIcons = {
  text: Type,
  image: Image,
  video: Video,
  audio: AudioLines,
  pdf: FileText,
} satisfies Record<(typeof inputModalities)[number], LucideIcon>;

function CapabilityChoice({
  label,
  icon: Icon,
  inherited,
  explicitOptIn = false,
  value,
  disabled,
  onChange,
}: {
  label: string;
  icon: LucideIcon;
  inherited: ModelCapabilitySupport;
  explicitOptIn?: boolean;
  value: boolean | undefined;
  disabled: boolean;
  onChange: (value: boolean) => void;
}) {
  const { t } = useTranslation('shell');
  const id = useId();
  const checked = explicitOptIn ? value === true : (value ?? inherited === 'supported');
  return (
    <label
      className="settings-capability-choice"
      htmlFor={id}
      data-state={checked ? 'checked' : 'unchecked'}
      data-disabled={disabled}
      title={
        explicitOptIn
          ? t('webSearch.nativeDescription')
          : value === undefined
            ? t('settings.inheritCapability', { status: t(`settings.support_${inherited}`) })
            : t(value ? 'settings.overrideSupported' : 'settings.overrideUnsupported')
      }
    >
      <Icon aria-hidden="true" className="size-icon-sm" />
      <span>{label}</span>
      <Switch
        id={id}
        aria-label={label}
        aria-describedby="model-capabilities-hint"
        disabled={disabled}
        checked={checked}
        onCheckedChange={onChange}
      />
    </label>
  );
}

export function ModelParametersDialog({
  item,
  catalog,
  protocol,
  nativeSearchAvailable = false,
  disabled,
  onApply,
  onClose,
  onReturnFocus,
}: {
  item: ModelProfileModel;
  catalog: ChatModelOption | undefined;
  protocol: ModelApiProtocol;
  nativeSearchAvailable?: boolean;
  disabled: boolean;
  onApply: (value: ModelProfileModel) => void;
  onClose: () => void;
  onReturnFocus: () => void;
}) {
  const { t, i18n } = useTranslation('shell');
  const [output, setOutput] = useState(String(item.settings.maxOutputTokens ?? ''));
  const [temperature, setTemperature] = useState(String(item.settings.temperature ?? ''));
  const [context, setContext] = useState(String(item.metadata?.contextWindow ?? ''));
  const [metadata, setMetadata] = useState<ModelMetadataOverrides>(
    structuredClone(item.metadata ?? {}),
  );
  const [reasoning, setReasoning] = useState<ModelReasoningOverride | undefined>(
    structuredClone(item.metadata?.reasoning),
  );
  const [levels, setLevels] = useState(item.metadata?.reasoning?.levels.join(', ') ?? '');
  const [patchText, setPatchText] = useState(
    item.metadata?.reasoning?.patches
      ? JSON.stringify(item.metadata.reasoning.patches, null, 2)
      : '',
  );
  const [previewLevel, setPreviewLevel] = useState(item.metadata?.reasoning?.defaultLevel ?? '');
  const [error, setError] = useState<ErrorKey | null>(null);
  const modelName = catalog?.modelName ?? item.offeringId;
  const numericContext = context ? Number(context) : catalog?.contextWindow;
  const contextHint =
    numericContext && Number.isSafeInteger(numericContext) && numericContext > 0
      ? formatContextTokens(numericContext)
      : null;
  const validLevels = splitLevels(levels);
  const protocolMismatch = reasoning !== undefined && reasoning.protocol !== protocol;
  const nativeWebSearchSupported =
    nativeSearchAvailable && catalog?.nativeWebSearch === 'supported';
  const changed = () => setError(null);
  const changeOverride = (key: 'nativeWebSearch' | 'structuredOutput', value: boolean) => {
    changed();
    setMetadata((previous) => ({ ...previous, [key]: value }));
  };
  const enableReasoning = (enabled: boolean) => {
    changed();
    if (!enabled) {
      setReasoning(undefined);
      return;
    }
    const catalogLevels = catalog?.reasoningForms.includes('effort')
      ? catalog.reasoningEfforts.filter((level) => level !== 'off')
      : [];
    const initialLevels = catalogLevels.length ? catalogLevels : ['on'];
    const defaultLevel = initialLevels.includes('medium') ? 'medium' : initialLevels[0]!;
    setLevels(initialLevels.join(', '));
    setPreviewLevel(defaultLevel);
    setPatchText('');
    setReasoning({
      protocol,
      levels: initialLevels,
      defaultLevel,
      allowOff: false,
      // 开关和预算的字段由用户明确填写，形态本身不足以推导厂商参数。
      mapping: catalogLevels.length
        ? protocol === 'anthropic'
          ? 'anthropic-adaptive'
          : 'openai-effort'
        : 'custom',
    });
  };
  const reasoningDraft = (): ModelReasoningOverride | undefined => {
    if (!reasoning) return undefined;
    const value = { ...reasoning, levels: validLevels };
    delete value.patches;
    if (reasoning.mapping === 'custom') value.patches = JSON.parse(patchText);
    return value;
  };
  let preview: string | null = null;
  if (reasoning && !protocolMismatch) {
    try {
      const patch = previewReasoningPatch(reasoningDraft()!, previewLevel);
      preview = patch ? JSON.stringify(patch, null, 2) : null;
    } catch {
      /* 未完成的 JSON 不生成请求预览。 */
    }
  }
  const apply = () => {
    const maxOutputTokens = output.trim() ? Number(output) : undefined;
    const temperatureValue = temperature.trim() ? Number(temperature) : undefined;
    if (
      (maxOutputTokens !== undefined &&
        (!Number.isSafeInteger(maxOutputTokens) || maxOutputTokens <= 0)) ||
      (temperatureValue !== undefined &&
        (!Number.isFinite(temperatureValue) || temperatureValue < 0 || temperatureValue > 2))
    ) {
      setError('invalidModelParameters');
      return;
    }
    if (
      maxOutputTokens !== undefined &&
      catalog?.maxOutputTokens != null &&
      maxOutputTokens > catalog.maxOutputTokens
    ) {
      setError('outputLimitExceeded');
      return;
    }
    const contextWindow = context.trim() ? Number(context) : undefined;
    if (
      contextWindow !== undefined &&
      (!Number.isSafeInteger(contextWindow) || contextWindow <= 0)
    ) {
      setError('invalidContextWindow');
      return;
    }
    let reasoningValue: ModelReasoningOverride | undefined;
    try {
      reasoningValue = reasoningDraft();
    } catch {
      setError('invalidReasoningPatch');
      return;
    }
    if (reasoningValue) {
      const parsed = reasoningOverrideSchema.safeParse(reasoningValue);
      if (!parsed.success) {
        const messages = parsed.error.issues.map((issue) => issue.message);
        setError(
          messages.includes('invalid-reasoning-protocol')
            ? 'invalidReasoningProtocol'
            : parsed.error.issues.some((issue) => issue.path.includes('patches'))
              ? 'invalidReasoningPatch'
              : 'invalidReasoningLevels',
        );
        return;
      }
      reasoningValue = normalizeReasoningOverride(parsed.data);
    }
    const updated = { ...metadata };
    if (contextWindow === undefined) delete updated.contextWindow;
    else updated.contextWindow = contextWindow;
    if (!reasoningValue) delete updated.reasoning;
    else updated.reasoning = reasoningValue;
    const normalized = normalizeModelMetadata(updated);
    onApply({
      offeringId: item.offeringId,
      settings: {
        ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }),
        ...(temperatureValue === undefined ? {} : { temperature: temperatureValue }),
      },
      ...(normalized ? { metadata: normalized } : {}),
    });
    onClose();
  };
  const reset = () => {
    setOutput('');
    setTemperature('');
    setContext('');
    setMetadata({});
    setReasoning(undefined);
    setLevels('');
    setPatchText('');
    changed();
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        className="settings-model-dialog settings-model-parameters-dialog"
        showCloseButton={false}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          onReturnFocus();
        }}
      >
        <DialogHeader>
          <DialogTitle>
            {t('settings.modelParameters')} · {modelName}
          </DialogTitle>
          <DialogDescription>{t('settings.modelParametersDescription')}</DialogDescription>
        </DialogHeader>
        <DialogClose asChild>
          <Button
            aria-label={t('settings.closeDialog')}
            className="settings-model-dialog-close"
            size="icon-sm"
            type="button"
            variant="ghost"
          >
            <X aria-hidden="true" className="size-icon-md" />
          </Button>
        </DialogClose>
        <div className="settings-model-parameters-body">
          <fieldset disabled={disabled}>
            <section className="settings-parameter-section" aria-labelledby="model-budget-heading">
              <h3 id="model-budget-heading">{t('settings.budgetSettings')}</h3>
              <div className="settings-model-parameter-fields">
                <label className="settings-parameter-context" htmlFor="model-parameter-context">
                  <span id="model-context-label">{t('settings.contextWindow')}</span>
                  <Input
                    aria-labelledby="model-context-label"
                    aria-describedby="model-context-hint"
                    aria-invalid={error === 'invalidContextWindow'}
                    id="model-parameter-context"
                    inputMode="numeric"
                    min={1}
                    step={1}
                    type="number"
                    value={context}
                    placeholder={
                      catalog?.contextWindow == null
                        ? t('settings.catalogUnknown')
                        : String(catalog.contextWindow)
                    }
                    onChange={(event) => {
                      changed();
                      setContext(event.currentTarget.value);
                    }}
                  />
                  <small id="model-context-hint">
                    {contextHint ?? t('settings.catalogUnknown')}
                    {' · '}
                    {t(context ? 'settings.valueOverridden' : 'settings.valueInherited')}
                  </small>
                </label>
                <label htmlFor="model-parameter-output-tokens">
                  <span id="model-output-label">{t('settings.outputTokens')}</span>
                  <Input
                    aria-labelledby="model-output-label"
                    aria-describedby="model-output-hint"
                    aria-invalid={
                      error === 'invalidModelParameters' || error === 'outputLimitExceeded'
                    }
                    id="model-parameter-output-tokens"
                    inputMode="numeric"
                    min={1}
                    max={catalog?.maxOutputTokens ?? undefined}
                    step={1}
                    type="number"
                    value={output}
                    placeholder={t('settings.parameterDefault')}
                    onChange={(event) => {
                      changed();
                      setOutput(event.currentTarget.value);
                    }}
                  />
                  <small id="model-output-hint">
                    {t('settings.catalogOutputLimit', {
                      limit:
                        catalog?.maxOutputTokens == null
                          ? t('settings.catalogUnknown')
                          : new Intl.NumberFormat(i18n.resolvedLanguage).format(
                              catalog.maxOutputTokens,
                            ),
                    })}
                  </small>
                </label>
                <label htmlFor="model-parameter-temperature">
                  <span id="model-temperature-label">{t('settings.temperature')}</span>
                  <Input
                    aria-invalid={error === 'invalidModelParameters'}
                    id="model-parameter-temperature"
                    aria-labelledby="model-temperature-label"
                    aria-describedby="model-temperature-hint"
                    disabled={catalog?.temperatureSupport === 'unsupported'}
                    min={0}
                    max={2}
                    step="any"
                    type="number"
                    value={temperature}
                    placeholder={t('settings.parameterDefault')}
                    onChange={(event) => {
                      changed();
                      setTemperature(event.currentTarget.value);
                    }}
                  />
                  <small id="model-temperature-hint">
                    {catalog?.temperatureSupport === 'unsupported'
                      ? t('settings.temperatureUnsupported')
                      : t('settings.catalogTemperature', {
                          status: t(`settings.support_${catalog?.temperatureSupport ?? 'unknown'}`),
                        })}
                  </small>
                </label>
              </div>
            </section>
            <section
              className="settings-parameter-section"
              aria-labelledby="model-capabilities-heading"
            >
              <h3 id="model-capabilities-heading">
                {t('settings.inputAndCapabilities')}
                <span className="settings-capability-pending">{t('settings.metadataOnly')}</span>
              </h3>
              <p className="settings-parameter-note" id="model-capabilities-hint">
                {t('settings.capabilityConfigHint')}
              </p>
              <div
                className="settings-capability-group"
                role="group"
                aria-labelledby="model-input-types-heading"
              >
                <h4 id="model-input-types-heading">{t('settings.inputTypes')}</h4>
                <div className="settings-capability-options">
                  {inputModalities.map((modality) => (
                    <CapabilityChoice
                      key={modality}
                      label={t(`settings.modality_${modality}`)}
                      icon={modalityIcons[modality]}
                      disabled={disabled}
                      inherited={
                        catalog?.inputModalities.includes(modality) ? 'supported' : 'unknown'
                      }
                      value={metadata.input?.[modality]}
                      onChange={(value) => {
                        changed();
                        setMetadata((previous) => ({
                          ...previous,
                          input: { ...previous.input, [modality]: value },
                        }));
                      }}
                    />
                  ))}
                </div>
              </div>
              <div
                className="settings-capability-group"
                role="group"
                aria-labelledby="model-capability-types-heading"
              >
                <h4 id="model-capability-types-heading">{t('settings.modelCapabilities')}</h4>
                <div className="settings-capability-options">
                  <CapabilityChoice
                    label={t('settings.structuredOutput')}
                    icon={Braces}
                    disabled={disabled}
                    inherited={catalog?.structuredOutput ?? 'unknown'}
                    value={metadata.structuredOutput}
                    onChange={(value) => changeOverride('structuredOutput', value)}
                  />
                  <CapabilityChoice
                    label={t('settings.nativeWebSearch')}
                    icon={Globe}
                    disabled={disabled || !nativeWebSearchSupported}
                    inherited={
                      nativeWebSearchSupported
                        ? (catalog?.nativeWebSearch ?? 'unknown')
                        : 'unsupported'
                    }
                    explicitOptIn
                    value={nativeWebSearchSupported ? metadata.nativeWebSearch : undefined}
                    onChange={(value) => changeOverride('nativeWebSearch', value)}
                  />
                  <p className="search-setting-note">{t('webSearch.nativeDescription')}</p>
                </div>
              </div>
            </section>
            <details
              className="settings-parameter-section settings-reasoning-section"
              open={Boolean(reasoning)}
            >
              <summary>
                {t('settings.reasoningSettings')}
                <span className="settings-capability-pending">
                  {t('settings.reasoningConnected')}
                </span>
              </summary>
              <p className="settings-parameter-note">
                {t('settings.catalogReasoning', {
                  status: t(`settings.support_${catalog?.reasoningSupport ?? 'unknown'}`),
                  levels: catalog?.reasoningEfforts.join(', ') || t('settings.catalogUnknown'),
                })}
              </p>
              <p className="settings-parameter-note">
                {t('settings.catalogReasoningControls', {
                  forms: catalog
                    ? catalog.reasoningForms.length
                      ? catalog.reasoningForms
                          .map((form) => t(`settings.reasoningForm_${form}`))
                          .join(' / ')
                      : t('settings.reasoningFormNone')
                    : t('settings.catalogUnknown'),
                  canDisable: t(
                    `settings.reasoningCanDisable_${catalog?.reasoningCanDisable ?? 'unknown'}`,
                  ),
                })}
              </p>
              <label className="settings-reasoning-toggle" htmlFor="model-reasoning-enabled">
                <span>{t('settings.customReasoning')}</span>
                <Switch
                  id="model-reasoning-enabled"
                  disabled={disabled}
                  checked={Boolean(reasoning)}
                  onCheckedChange={enableReasoning}
                />
              </label>
              {!reasoning && (
                <p className="settings-parameter-note">{t('settings.reasoningInherited')}</p>
              )}
              {reasoning && (
                <div className="settings-reasoning-fields">
                  {protocolMismatch && (
                    <p className="settings-model-parameters-error">
                      {t('settings.reasoningProtocolMismatch', { protocol: reasoning.protocol })}
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => enableReasoning(true)}
                      >
                        {t('settings.resetForProtocol')}
                      </Button>
                    </p>
                  )}
                  <label htmlFor="model-reasoning-levels">
                    <span id="model-levels-label">{t('settings.reasoningLevels')}</span>
                    <Input
                      aria-labelledby="model-levels-label"
                      aria-describedby="model-levels-hint"
                      aria-invalid={error === 'invalidReasoningLevels'}
                      id="model-reasoning-levels"
                      maxLength={1040}
                      value={levels}
                      onChange={(event) => {
                        changed();
                        setLevels(event.currentTarget.value);
                      }}
                    />
                    <small id="model-levels-hint">{t('settings.reasoningLevelsHint')}</small>
                  </label>
                  <div className="settings-model-parameter-fields">
                    <label htmlFor="model-reasoning-default">
                      <span id="model-reasoning-default-label">
                        {t('settings.reasoningDefault')}
                      </span>
                      <Select
                        aria-labelledby="model-reasoning-default-label"
                        id="model-reasoning-default"
                        options={[...new Set(validLevels)].map((level) => ({
                          value: level,
                          label: level,
                        }))}
                        placeholder={t('settings.selectReasoningLevel')}
                        value={reasoning.defaultLevel || undefined}
                        onValueChange={(value) => {
                          changed();
                          setReasoning({ ...reasoning, defaultLevel: value });
                          setPreviewLevel(value);
                        }}
                      />
                    </label>
                    <label htmlFor="model-reasoning-mapping">
                      <span id="model-reasoning-mapping-label">
                        {t('settings.reasoningMapping')}
                      </span>
                      <Select
                        aria-labelledby="model-reasoning-mapping-label"
                        id="model-reasoning-mapping"
                        options={reasoningMappings
                          .filter((mapping) =>
                            mapping === 'openai-effort'
                              ? reasoning.protocol !== 'anthropic'
                              : mapping === 'anthropic-adaptive'
                                ? reasoning.protocol === 'anthropic'
                                : true,
                          )
                          .map((mapping) => ({
                            value: mapping,
                            label: t(`settings.mapping_${mapping}`),
                          }))}
                        value={reasoning.mapping}
                        onValueChange={(value) => {
                          changed();
                          const next = {
                            ...reasoning,
                            mapping: value as ModelReasoningOverride['mapping'],
                          };
                          delete next.patches;
                          setReasoning(next);
                        }}
                      />
                    </label>
                  </div>
                  <label className="settings-reasoning-toggle" htmlFor="model-reasoning-allow-off">
                    <span>{t('settings.reasoningAllowOff')}</span>
                    <Switch
                      id="model-reasoning-allow-off"
                      disabled={disabled}
                      checked={reasoning.allowOff}
                      onCheckedChange={(allowOff) => {
                        changed();
                        setReasoning({ ...reasoning, allowOff });
                      }}
                    />
                  </label>
                  {(reasoning.mapping === 'thinking-type' ||
                    reasoning.mapping === 'enable-thinking') && (
                    <p className="settings-parameter-note">{t('settings.reasoningToggleOnly')}</p>
                  )}
                  {reasoning.mapping === 'custom' && (
                    <label htmlFor="model-reasoning-patches">
                      <span id="model-patches-label">{t('settings.reasoningPatches')}</span>
                      <textarea
                        aria-labelledby="model-patches-label"
                        aria-describedby="model-patches-hint"
                        aria-invalid={error === 'invalidReasoningPatch'}
                        id="model-reasoning-patches"
                        spellCheck={false}
                        maxLength={32768}
                        value={patchText}
                        placeholder={
                          '{\n  "low": { "reasoning_effort": "low" },\n  "high": { "reasoning_effort": "high" }\n}'
                        }
                        onChange={(event) => {
                          changed();
                          setPatchText(event.currentTarget.value);
                        }}
                      />
                      <small id="model-patches-hint">{t('settings.reasoningPatchesHint')}</small>
                    </label>
                  )}
                  <div className="settings-reasoning-preview">
                    <label htmlFor="model-reasoning-preview">
                      <span id="model-reasoning-preview-label">
                        {t('settings.reasoningPreview')}
                      </span>
                      <Select
                        aria-labelledby="model-reasoning-preview-label"
                        id="model-reasoning-preview"
                        options={[
                          ...new Set([...validLevels, ...(reasoning.allowOff ? ['off'] : [])]),
                        ].map((level) => ({ value: level, label: level }))}
                        placeholder={t('settings.selectReasoningLevel')}
                        value={previewLevel || undefined}
                        onValueChange={setPreviewLevel}
                      />
                    </label>
                    <pre aria-live="polite">
                      {preview ?? t('settings.reasoningPreviewUnavailable')}
                    </pre>
                    <p className="settings-parameter-note">{t('settings.reasoningPreviewHint')}</p>
                  </div>
                </div>
              )}
            </details>
          </fieldset>
        </div>
        {error && (
          <p className="settings-model-parameters-error" role="alert">
            {t(`settings.${error}`)}
          </p>
        )}
        <DialogFooter className="settings-model-dialog-footer settings-model-parameters-footer">
          <Button
            className="settings-parameters-reset"
            disabled={disabled}
            onClick={reset}
            size="sm"
            type="button"
            variant="ghost"
          >
            <RotateCcw aria-hidden="true" className="size-icon-sm" />
            {t('settings.resetModelOverrides')}
          </Button>
          <DialogClose asChild>
            <Button type="button" variant="outline">
              {t('settings.cancelParameters')}
            </Button>
          </DialogClose>
          <Button disabled={disabled} type="button" onClick={apply}>
            {t('settings.done')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
