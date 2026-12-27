import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ScrapbookIcon } from '../../components/scrapbook-icon';
import { Sparkles } from 'lucide-react';
import type { DesktopApi } from '../../../../shared/contracts/app';
import type { ModelServiceProfile, ModelServiceVendor } from '../../../../shared/contracts/chat';
import type {
  ModelAssistanceSettings,
  ModelAssistanceSettingsPatch,
} from '../../../../shared/contracts/model-assistance';
import { canCallModelProfile } from '../../../../shared/models/model-endpoint';
import { Button } from '../../components/ui/button';
import { Select } from '../../components/ui/select';
import { Switch } from '../../components/ui/switch';

type Selection = NonNullable<ModelAssistanceSettings['selection']>;

function selectionValue(selection: Selection) {
  return JSON.stringify([selection.profileId, selection.offeringId]);
}

export function ModelAssistanceSettingsSection({
  services,
  profiles,
  vendors,
  loadingModels,
  onOpenModelSettings,
}: {
  services: Pick<DesktopApi, 'getModelAssistanceSettings' | 'saveModelAssistanceSettings'>;
  profiles: ModelServiceProfile[];
  vendors: ModelServiceVendor[];
  loadingModels: boolean;
  onOpenModelSettings: () => void;
}) {
  const { t } = useTranslation('shell');
  const sectionId = useId();
  const enabledId = `${sectionId}-enabled`;
  const modelId = `${sectionId}-model`;
  const autoTitleId = `${sectionId}-auto-title`;
  const nextMessageId = `${sectionId}-next-message`;
  const [settings, setSettings] = useState<ModelAssistanceSettings>();
  const [pending, setPending] = useState(false);
  const [loadRevision, setLoadRevision] = useState(0);
  const [error, setError] = useState<'loadFailed' | 'saveFailed'>();

  useEffect(() => {
    let current = true;
    setError(undefined);
    void services
      .getModelAssistanceSettings()
      .then((value) => {
        if (current) setSettings(value);
      })
      .catch(() => {
        if (current) setError('loadFailed');
      });
    return () => {
      current = false;
    };
  }, [services, loadRevision]);

  async function save(patch: ModelAssistanceSettingsPatch) {
    if (!settings || pending) return;
    setPending(true);
    setError(undefined);
    try {
      setSettings(await services.saveModelAssistanceSettings(patch));
    } catch {
      setError('saveFailed');
    } finally {
      setPending(false);
    }
  }

  const channels = vendors.flatMap((vendor) => vendor.channels);
  const choices = profiles.flatMap((profile) => {
    const channel = channels.find((entry) => entry.providerId === profile.providerId);
    return (channel?.models ?? [])
      .filter((model) => canCallModelProfile(profile, channel, model.offeringId))
      .map((model) => {
        const selection: Selection = { profileId: profile.profileId, offeringId: model.offeringId };
        return {
          selection,
          value: selectionValue(selection),
          label: t('settings.modelAssistance.modelOption', {
            profile: profile.name,
            model: model.modelName,
          }),
        };
      });
  });
  const value = settings?.selection ? selectionValue(settings.selection) : undefined;
  const selected = choices.find((choice) => choice.value === value);
  const unavailable = !loadingModels && Boolean(value && !selected);
  const needsModels = !loadingModels && choices.length === 0;

  return (
    <>
      <h2 className="settings-preference-heading">
        <ScrapbookIcon name="model-assist" fallback={Sparkles} aria-hidden="true" />
        {t('settings.modelAssistance.heading')}
      </h2>
      <div className="settings-preference-group">
        <div className="command-setting-row">
          <div>
            <label htmlFor={enabledId}>{t('settings.modelAssistance.enabled')}</label>
            <p id={`${enabledId}-description`}>{t('settings.modelAssistance.description')}</p>
            {error && (
              <p role="alert" className="command-setting-note">
                {t(`settings.modelAssistance.${error}`)}
                {error === 'loadFailed' && (
                  <Button size="sm" variant="ghost" onClick={() => setLoadRevision((n) => n + 1)}>
                    {t('settings.modelAssistance.retry')}
                  </Button>
                )}
              </p>
            )}
          </div>
          <Switch
            id={enabledId}
            aria-describedby={`${enabledId}-description`}
            checked={settings?.enabled ?? false}
            disabled={!settings || pending}
            onCheckedChange={(enabled) => void save({ enabled })}
          />
        </div>
        {settings?.enabled && (
          <>
            <div className="command-setting-row">
              <div>
                <label id={`${modelId}-label`} htmlFor={modelId}>
                  {t('settings.modelAssistance.model')}
                </label>
                <p id={`${modelId}-description`}>
                  {t(
                    unavailable
                      ? 'settings.modelAssistance.unavailable'
                      : needsModels
                        ? 'settings.modelAssistance.noModels'
                        : 'settings.modelAssistance.modelDescription',
                  )}
                </p>
                {(unavailable || needsModels) && (
                  <Button size="sm" variant="ghost" onClick={onOpenModelSettings}>
                    {t('chat.modelSettings')}
                  </Button>
                )}
              </div>
              <div className="command-setting-control">
                <Select
                  key={selected ? 'selected' : 'unselected'}
                  id={modelId}
                  aria-labelledby={`${modelId}-label`}
                  aria-describedby={`${modelId}-description`}
                  className="model-assistance-select"
                  contentClassName="model-assistance-select-content"
                  {...(selected ? { title: selected.label } : {})}
                  value={selected?.value}
                  placeholder={t('settings.modelAssistance.chooseModel')}
                  options={choices}
                  disabled={pending || loadingModels || needsModels}
                  onValueChange={(next) => {
                    const choice = choices.find((item) => item.value === next);
                    if (choice) void save({ selection: choice.selection });
                  }}
                />
              </div>
            </div>
            <div className="command-setting-row">
              <div>
                <label htmlFor={autoTitleId}>{t('settings.modelAssistance.autoTitle')}</label>
                <p id={`${autoTitleId}-description`}>
                  {t('settings.modelAssistance.autoTitleDescription')}
                </p>
              </div>
              <Switch
                id={autoTitleId}
                aria-describedby={`${autoTitleId}-description`}
                checked={settings.autoTitle}
                disabled={pending || (!selected && !settings.autoTitle)}
                onCheckedChange={(autoTitle) => void save({ autoTitle })}
              />
            </div>
            <div className="command-setting-row">
              <div>
                <label htmlFor={nextMessageId}>
                  {t('settings.modelAssistance.nextMessageSuggestions')}
                </label>
                <p id={`${nextMessageId}-description`}>
                  {t('settings.modelAssistance.nextMessageSuggestionsDescription')}
                </p>
              </div>
              <Switch
                id={nextMessageId}
                aria-describedby={`${nextMessageId}-description`}
                checked={settings.nextMessageSuggestions}
                disabled={pending || (!selected && !settings.nextMessageSuggestions)}
                onCheckedChange={(nextMessageSuggestions) => void save({ nextMessageSuggestions })}
              />
            </div>
          </>
        )}
      </div>
    </>
  );
}
