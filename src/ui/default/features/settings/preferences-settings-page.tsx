import { useEffect, useState } from 'react';
import { Network } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { DesktopApi } from '../../../../shared/contracts/app';
import {
  MODEL_RETRY_LIMIT,
  MODEL_TIMEOUT_OPTIONS,
  DEFAULT_MODEL_PREFERENCES,
  type ModelPreferences,
} from '../../../../shared/contracts/model-preferences';
import { Select } from '../../components/ui/select';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { AskSettingsSection } from './ask-settings-section';

export function PreferencesSettingsPage({
  services,
}: {
  services: Pick<
    DesktopApi,
    'getModelPreferences' | 'saveModelPreferences' | 'getAskSettings' | 'saveAskSettings'
  >;
}) {
  const { t } = useTranslation('shell');
  const [settings, setSettings] = useState<ModelPreferences | null>(null);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const [threshold, setThreshold] = useState('80');
  const [outputMode, setOutputMode] = useState('auto');
  const [outputLimit, setOutputLimit] = useState('');
  useEffect(() => {
    let active = true;
    setFailed(false);
    void services
      .getModelPreferences()
      .then((value) => {
        if (active) {
          setSettings(value);
          setThreshold(String(value.contextCompactThresholdPercent ?? 80));
          setOutputMode(value.maxOutputTokens == null ? 'auto' : 'custom');
          setOutputLimit(value.maxOutputTokens == null ? '' : String(value.maxOutputTokens));
        }
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
    };
  }, [services, revision]);
  async function save(patch: Partial<ModelPreferences>) {
    if (!settings || pending) return;
    setPending(true);
    setFailed(false);
    try {
      setSettings(await services.saveModelPreferences({ ...settings, ...patch }));
    } catch {
      setFailed(true);
      if ('maxOutputTokens' in patch)
        setOutputMode(settings.maxOutputTokens == null ? 'auto' : 'custom');
    } finally {
      setPending(false);
    }
  }
  return (
    <section className="settings-page">
      <div className="settings-page-content">
        <header className="settings-page-header">
          <h1>{t('settings.preferences')}</h1>
        </header>
        <h2 className="settings-preference-heading">
          <Network aria-hidden="true" className="size-icon-md" />
          {t('settings.modelRequestSection')}
        </h2>
        <div className="settings-preference-group settings-model-request">
          <div className="command-setting-row">
            <div>
              <h3 id="model-timeout-title">{t('settings.modelRequestTimeout')}</h3>
              <p id="model-timeout-description">{t('settings.modelRequestTimeoutDescription')}</p>
            </div>
            <div className="command-setting-control">
              <Select
                value={String(settings?.timeoutMs ?? '')}
                disabled={!settings || pending}
                aria-labelledby="model-timeout-title"
                aria-describedby="model-timeout-description"
                onValueChange={(value) => void save({ timeoutMs: Number(value) })}
                options={MODEL_TIMEOUT_OPTIONS.map((value) => ({
                  value: String(value),
                  label: t('settings.modelTimeoutMinutes', { count: value / 60_000 }),
                }))}
              />
            </div>
          </div>
          <div className="command-setting-row">
            <div>
              <h3 id="model-retry-title">{t('settings.modelRetryCount')}</h3>
              <p id="model-retry-description">{t('settings.modelRetryDescription')}</p>
            </div>
            <div className="command-setting-control">
              <Select
                value={String(settings?.retryCount ?? '')}
                disabled={!settings || pending}
                aria-labelledby="model-retry-title"
                aria-describedby="model-retry-description"
                onValueChange={(value) => void save({ retryCount: Number(value) })}
                options={Array.from({ length: MODEL_RETRY_LIMIT + 1 }, (_, count) => ({
                  value: String(count),
                  label:
                    count === 0
                      ? t('settings.modelRetryDisabled')
                      : t('settings.modelRetryTimes', { count }),
                }))}
              />
            </div>
          </div>
          <div className="command-setting-row">
            <div>
              <h3 id="model-output-title">{t('settings.modelOutputLimit')}</h3>
              <p id="model-output-description">{t('settings.modelOutputDescription')}</p>
            </div>
            <div className="command-setting-control settings-output-control">
              <Select
                value={outputMode}
                disabled={!settings || pending}
                aria-labelledby="model-output-title"
                aria-describedby="model-output-description"
                options={[
                  { value: 'auto', label: t('settings.modelOutputAuto') },
                  { value: 'custom', label: t('settings.modelOutputCustom') },
                ]}
                onValueChange={(mode) => {
                  setOutputMode(mode);
                  if (mode === 'auto') void save({ maxOutputTokens: null });
                }}
              />
              {outputMode === 'custom' && (
                <>
                  <Input
                    type="number"
                    min={1}
                    step={1}
                    value={outputLimit}
                    disabled={!settings || pending}
                    aria-label={t('settings.modelOutputTokens')}
                    aria-describedby="model-output-description"
                    onChange={(event) => setOutputLimit(event.target.value)}
                  />
                  <Button
                    variant="outline"
                    aria-label={t('settings.modelOutputSave')}
                    disabled={
                      !settings ||
                      pending ||
                      !/^\d+$/.test(outputLimit) ||
                      !Number.isSafeInteger(Number(outputLimit)) ||
                      Number(outputLimit) <= 0 ||
                      Number(outputLimit) === settings.maxOutputTokens
                    }
                    onClick={() => void save({ maxOutputTokens: Number(outputLimit) })}
                  >
                    {t('settings.contextCompactSave')}
                  </Button>
                </>
              )}
            </div>
          </div>
        </div>
        <h2 className="settings-preference-heading">{t('settings.contextCompactSection')}</h2>
        <div className="settings-preference-group">
          <div className="command-setting-row">
            <div>
              <h3 id="context-compact-title">{t('settings.contextCompactThreshold')}</h3>
              <p id="context-compact-description">{t('settings.contextCompactDescription')}</p>
            </div>
            <div className="command-setting-control">
              <Input
                type="number"
                min={10}
                max={100}
                step={1}
                value={threshold}
                disabled={!settings || pending}
                aria-labelledby="context-compact-title"
                aria-describedby="context-compact-description"
                onChange={(event) => setThreshold(event.target.value)}
              />
              <Button
                variant="outline"
                disabled={
                  !settings ||
                  pending ||
                  !/^\d+$/.test(threshold) ||
                  Number(threshold) < 10 ||
                  Number(threshold) > 100 ||
                  Number(threshold) ===
                    (settings.contextCompactThresholdPercent ??
                      DEFAULT_MODEL_PREFERENCES.contextCompactThresholdPercent)
                }
                onClick={() => void save({ contextCompactThresholdPercent: Number(threshold) })}
              >
                {t('settings.contextCompactSave')}
              </Button>
            </div>
          </div>
        </div>
        {failed && (
          <p className="command-setting-note" role="alert">
            {t('settings.modelPreferencesFailed')}
            <Button size="sm" variant="ghost" onClick={() => setRevision((value) => value + 1)}>
              {t('ask.retry')}
            </Button>
          </p>
        )}
        <AskSettingsSection services={services} />
      </div>
    </section>
  );
}
