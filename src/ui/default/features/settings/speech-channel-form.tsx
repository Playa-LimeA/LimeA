import { Fragment, useState, type ComponentProps } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { validateFields } from '../../../../shared/contracts/speech-configuration';
import type { JsonValue } from '@limea/plugin-api';
import type { SpeechLabel, SpeechChannelView } from '../../../../shared/contracts/speech-channels';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Select } from '../../components/ui/select';
import { Slider } from '../../components/ui/slider';
import { Switch } from '../../components/ui/switch';
import { useTranslation } from 'react-i18next';
import { SpeechVoicePicker } from './speech-voice-picker';
function SpeechSecretInput(props: ComponentProps<typeof Input>) {
  const { t } = useTranslation('shell');
  const [visible, setVisible] = useState(false);
  return (
    <div className="settings-key-input">
      <Input {...props} type={visible ? 'text' : 'password'} />
      <Button
        type="button"
        size="icon-sm"
        variant="ghost"
        disabled={props.disabled}
        aria-label={t(visible ? 'settings.hideKey' : 'settings.showKey')}
        aria-pressed={visible}
        onClick={() => setVisible((v) => !v)}
      >
        {visible ? <EyeOff /> : <Eye />}
      </Button>
    </div>
  );
}
export const speechLabelText = (label: SpeechLabel | undefined, language: string) =>
  typeof label === 'string'
    ? label
    : label
      ? ((language.startsWith('zh') ? label.zh : label.en) ?? label.default)
      : '';
export function SpeechChannelForm({
  channel,
  options,
  secrets,
  language,
  disabled,
  canAct,
  canChooseFile,
  models,
  onEdit,
  onSecret,
  onChooseFile,
}: {
  channel: SpeechChannelView;
  options: Record<string, JsonValue>;
  secrets: Record<string, string | null>;
  language: string;
  disabled: boolean;
  canAct: boolean;
  canChooseFile: boolean;
  models: { value: string; label: string }[];
  onEdit: (key: string, value: JsonValue) => void;
  onSecret: (key: string, value: string | null) => void;
  onChooseFile: (key: string) => void;
}) {
  const { t } = useTranslation('shell');
  const common = validateFields(channel.descriptor, {
    ...channel.configuration,
    options,
    credentials: {
      ...channel.configuration.credentials,
      ...Object.fromEntries(Object.entries(secrets).map(([k, v]) => [k, Boolean(v)])),
    },
  });
  const errors = common.status === 'ready' ? {} : (common.fields ?? {});
  return (
    <div className="settings-preference-group settings-service-group">
      {channel.descriptor.fields
        .filter((f) => !f.visibleWhen || options[f.visibleWhen.field] === f.visibleWhen.equals)
        .map((field, index, visible) => {
          const id =
            field.key === 'voiceId'
              ? 'speech-voice'
              : field.key === 'apiKey'
                ? 'speech-key'
                : `speech-field-${field.key}`;
          const value = options[field.key];
          const Control = field.type === 'secret' ? SpeechSecretInput : Input;
          const error = errors[field.key] ?? channel.fields?.[field.key];
          const label = speechLabelText(field.label, language);
          const choices =
            field.key === (channel.descriptor.modelField ?? 'model') && models.length
              ? models
              : (field.choices?.map((v) => ({
                  value: v.value,
                  label: speechLabelText(v.label, language),
                })) ?? []);
          // 数值字段在声明了上下限时改用滑块，超出范围的旧值按边界显示
          const sliderRange =
            field.type === 'number' && field.min !== undefined && field.max !== undefined
              ? { min: field.min, max: field.max, step: field.step ?? 1 }
              : null;
          const rawNumber = typeof value === 'number' ? value : Number(field.default ?? 0);
          const sliderValue = sliderRange
            ? Math.min(sliderRange.max, Math.max(sliderRange.min, rawNumber))
            : 0;
          const sliderText =
            sliderRange && sliderRange.step < 1
              ? sliderValue.toFixed(1).replace(/\.0$/, '')
              : String(Math.round(sliderValue));
          return (
            <Fragment key={field.key}>
              {field.group &&
                speechLabelText(field.group, language) !==
                  speechLabelText(visible[index - 1]?.group, language) && (
                  <h3 className="speech-field-group-title">
                    {speechLabelText(field.group, language)}
                  </h3>
                )}
              <div className="command-setting-row">
                <div>
                  <h3 id={id + '-label'}>{label}</h3>
                  {field.description && (
                    <p id={id + '-description'}>{speechLabelText(field.description, language)}</p>
                  )}
                  {field.type === 'secret' && (
                    <p>
                      {t(
                        channel.configuration.credentials[field.key]
                          ? 'webSearch.keySaved'
                          : 'webSearch.keyDescription',
                      )}
                    </p>
                  )}
                  {error && (
                    <p className="search-settings-feedback" data-error="true">
                      {t(
                        error === 'required'
                          ? 'speechPlugins.fieldRequired'
                          : 'speechPlugins.fieldInvalid',
                      )}
                    </p>
                  )}
                </div>
                <div className="speech-setting-controls">
                  {field.type === 'toggle' ? (
                    <Switch
                      aria-labelledby={id + '-label'}
                      disabled={disabled}
                      checked={Boolean(value)}
                      onCheckedChange={(v) => onEdit(field.key, v)}
                    />
                  ) : field.type === 'select' && choices.length ? (
                    <Select
                      className="speech-setting-input"
                      aria-labelledby={id + '-label'}
                      value={String(value ?? '')}
                      disabled={disabled}
                      options={choices}
                      onValueChange={(v) => onEdit(field.key, v)}
                    />
                  ) : field.type === 'file' ? (
                    <Button
                      type="button"
                      variant="outline"
                      aria-describedby={field.description ? id + '-description' : undefined}
                      disabled={disabled || !canChooseFile}
                      onClick={() => onChooseFile(field.key)}
                    >
                      {t(value ? 'speechPlugins.fileSelected' : 'speechPlugins.chooseFile')}
                    </Button>
                  ) : field.type === 'textarea' ? (
                    <textarea
                      className="speech-setting-input speech-plugin-textarea"
                      id={id}
                      aria-labelledby={id + '-label'}
                      maxLength={field.maxLength}
                      disabled={disabled}
                      value={String(value ?? '')}
                      onChange={(e) => onEdit(field.key, e.target.value)}
                    />
                  ) : sliderRange ? (
                    <div className="speech-number-slider">
                      <Slider
                        aria-label={label}
                        className="speech-number-track"
                        disabled={disabled}
                        max={sliderRange.max}
                        min={sliderRange.min}
                        onValueChange={(next) => {
                          const nextValue = next[0];
                          if (nextValue === undefined) return;
                          onEdit(field.key, nextValue);
                        }}
                        step={sliderRange.step}
                        value={[sliderValue]}
                      />
                      <output className="speech-number-value">{sliderText}</output>
                    </div>
                  ) : (
                    <Control
                      id={id}
                      className={
                        field.type === 'number' ? 'speech-number-input' : 'speech-setting-input'
                      }
                      aria-labelledby={id + '-label'}
                      aria-invalid={Boolean(error)}
                      type={
                        field.type === 'secret'
                          ? 'password'
                          : field.type === 'number'
                            ? 'number'
                            : 'text'
                      }
                      autoComplete={field.type === 'secret' ? 'new-password' : 'off'}
                      disabled={disabled}
                      min={field.min}
                      max={field.max}
                      step={field.step}
                      maxLength={field.maxLength}
                      value={
                        field.type === 'secret' ? (secrets[field.key] ?? '') : String(value ?? '')
                      }
                      onChange={(e) =>
                        field.type === 'secret'
                          ? onSecret(field.key, e.target.value)
                          : onEdit(
                              field.key,
                              field.type === 'number'
                                ? e.target.value === ''
                                  ? ''
                                  : Number(e.target.value)
                                : e.target.value,
                            )
                      }
                    />
                  )}
                  {field.type === 'secret' && channel.configuration.credentials[field.key] && (
                    <Button
                      variant="ghost"
                      type="button"
                      disabled={disabled}
                      onClick={() => onSecret(field.key, null)}
                    >
                      {t(
                        secrets[field.key] === null
                          ? 'speechPlugins.willClear'
                          : 'webSearch.clearKey',
                      )}
                    </Button>
                  )}
                  {field.key === channel.descriptor.voiceField &&
                    channel.descriptor.capabilities.listVoices && (
                      <SpeechVoicePicker
                        providerId={channel.descriptor.id}
                        value={String(value ?? '')}
                        revision={channel.configuration.revision}
                        disabled={disabled || !canAct}
                        canRefresh={
                          canAct &&
                          !disabled &&
                          channel.descriptor.fields
                            .filter((f) => f.type === 'secret' && f.required)
                            .every((f) => channel.configuration.credentials[f.key])
                        }
                        onSelect={(v) => onEdit(field.key, v)}
                      />
                    )}
                </div>
              </div>
            </Fragment>
          );
        })}
    </div>
  );
}
