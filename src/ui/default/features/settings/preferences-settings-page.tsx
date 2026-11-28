import { useEffect, useState } from 'react';
import { Network } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { DesktopApi } from '../../../../shared/contracts/app';
import {
  DEFAULT_COMPACTION_KEEP_TURNS,
  DEFAULT_COMPACTION_MODE,
  MAX_COMPACTION_KEEP_TURNS,
  MODEL_RETRY_LIMIT,
  MODEL_TIMEOUT_OPTIONS,
  DEFAULT_MODEL_PREFERENCES,
  type ModelPreferences,
} from '../../../../shared/contracts/model-preferences';
import { Select } from '../../components/ui/select';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Slider } from '../../components/ui/slider';
import { AskSettingsSection } from './ask-settings-section';
import { MorningBriefSettingsSection } from './morning-brief-settings-section';

const DEFAULT_COMPACT_THRESHOLD = DEFAULT_MODEL_PREFERENCES.contextCompactThresholdPercent ?? 80;

export function PreferencesSettingsPage({
  services,
}: {
  services: Pick<
    DesktopApi,
    | 'getModelPreferences'
    | 'saveModelPreferences'
    | 'getAskSettings'
    | 'saveAskSettings'
    | 'getMorningBriefSettings'
    | 'saveMorningBriefSettings'
  >;
}) {
  const { t } = useTranslation('shell');
  const [settings, setSettings] = useState<ModelPreferences | null>(null);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const [threshold, setThreshold] = useState(DEFAULT_COMPACT_THRESHOLD);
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
          setThreshold(value.contextCompactThresholdPercent ?? DEFAULT_COMPACT_THRESHOLD);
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
      const saved = await services.saveModelPreferences({ ...settings, ...patch });
      setSettings(saved);
      if ('contextCompactThresholdPercent' in patch)
        setThreshold(saved.contextCompactThresholdPercent ?? DEFAULT_COMPACT_THRESHOLD);
    } catch {
      setFailed(true);
      if ('maxOutputTokens' in patch)
        setOutputMode(settings.maxOutputTokens == null ? 'auto' : 'custom');
      if ('contextCompactThresholdPercent' in patch)
        setThreshold(settings.contextCompactThresholdPercent ?? DEFAULT_COMPACT_THRESHOLD);
    } finally {
      setPending(false);
    }
  }
  const compactionMode = settings?.contextCompactionMode ?? DEFAULT_COMPACTION_MODE;
  return (
    <section className="settings-page">
      <div className="settings-page-content">
        <header className="settings-page-header">
          <h1>{t('settings.preferences')}</h1>
          <p className="mt-2 text-ui-sm leading-relaxed text-muted-foreground">
            {t('settings.preferencesDescription')}
          </p>
        </header>
        <h2 className="settings-preference-heading">
          <Network aria-hidden="true" />
          {t('settings.modelRequestSection')}
        </h2>
        <div className="settings-preference-group settings-preferences-group">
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
          <div className="command-setting-row">
            <div>
              <h3 id="context-mode-title">{t('settings.contextCompactionMode')}</h3>
              <p id="context-mode-description">
                {t(
                  compactionMode === 'index'
                    ? 'settings.indexCompactionDescription'
                    : 'settings.standardCompactionDescription',
                )}
              </p>
            </div>
            <div className="command-setting-control">
              <Select
                value={compactionMode}
                disabled={!settings || pending}
                aria-labelledby="context-mode-title"
                aria-describedby="context-mode-description"
                options={[
                  { value: 'standard', label: t('settings.standardCompaction') },
                  { value: 'index', label: t('settings.indexCompaction') },
                ]}
                onValueChange={(value) => {
                  if (value === 'standard' || value === 'index')
                    void save({ contextCompactionMode: value });
                }}
              />
            </div>
          </div>
          {compactionMode === 'standard' && (
            <div className="command-setting-row">
              <div>
                <h3 id="context-keep-title">{t('settings.contextKeepTurns')}</h3>
                <p id="context-keep-description">{t('settings.contextKeepTurnsDescription')}</p>
              </div>
              <div className="command-setting-control">
                <Select
                  value={String(
                    settings?.contextCompactionKeepTurns ?? DEFAULT_COMPACTION_KEEP_TURNS,
                  )}
                  disabled={!settings || pending}
                  aria-labelledby="context-keep-title"
                  aria-describedby="context-keep-description"
                  options={Array.from({ length: MAX_COMPACTION_KEEP_TURNS }, (_, i) => ({
                    value: String(i + 1),
                    label: t('settings.contextTurnCount', { count: i + 1 }),
                  }))}
                  onValueChange={(value) =>
                    void save({ contextCompactionKeepTurns: Number(value) })
                  }
                />
              </div>
            </div>
          )}
          <div className="command-setting-row">
            <div>
              <h3 id="context-compact-title">{t('settings.contextCompactThreshold')}</h3>
              <p id="context-compact-description">{t('settings.contextCompactDescription')}</p>
            </div>
            <div className="command-setting-control settings-slider-control">
              <Slider
                min={10}
                max={100}
                step={1}
                value={[threshold]}
                disabled={!settings || pending}
                aria-labelledby="context-compact-title"
                aria-describedby="context-compact-description"
                aria-valuetext={`${threshold}%`}
                onValueChange={([value]) => {
                  if (value !== undefined) setThreshold(value);
                }}
                onValueCommit={([value]) => {
                  if (
                    value !== undefined &&
                    value !==
                      (settings?.contextCompactThresholdPercent ?? DEFAULT_COMPACT_THRESHOLD)
                  )
                    void save({ contextCompactThresholdPercent: value });
                }}
              />
              <span className="settings-type-value" aria-hidden="true">
                {threshold}%
              </span>
            </div>
          </div>
          <AskSettingsSection services={services} />
          <MorningBriefSettingsSection services={services} />
        </div>
        {failed && (
          <p className="command-setting-note" role="alert">
            {t('settings.modelPreferencesFailed')}
            <Button size="sm" variant="ghost" onClick={() => setRevision((value) => value + 1)}>
              {t('ask.retry')}
            </Button>
          </p>
        )}
      </div>
    </section>
  );
}
