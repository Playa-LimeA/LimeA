import { ScrapbookIcon } from '../../components/scrapbook-icon';
import { useEffect, useRef, useState } from 'react';
import { Sparkles } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { PluginManagementApi } from '../../../../shared/contracts/plugin-management';
import {
  TOWN_EVENT_DAILY_POLISH_LIMIT_OPTIONS,
  type TownEventSettingsState,
  type UpdateTownEventSettingsInput,
} from '../../../../shared/contracts/town-events';
import { Button } from '../../components/ui/button';

export function TownEventsSection({
  services,
}: {
  services: Pick<
    PluginManagementApi,
    'getTownEventSettings' | 'updateTownEventSettings' | 'pluginCommand'
  >;
}) {
  const { t } = useTranslation('shell');
  const [settings, setSettings] = useState<TownEventSettingsState>();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [retry, setRetry] = useState(0);
  const [feedback, setFeedback] = useState<
    'saved' | 'cleared' | 'loadFailed' | 'saveFailed' | 'clearFailed'
  >();
  const lifetime = useRef<AbortController>(undefined);

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    setLoading(true);
    setSaving(false);
    setClearing(false);
    setFeedback(undefined);
    void services
      .getTownEventSettings()
      .then((value) => {
        if (!controller.signal.aborted) setSettings(value);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFeedback('loadFailed');
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [services, retry]);

  async function save(input: UpdateTownEventSettingsInput) {
    const signal = lifetime.current?.signal;
    if (saving || !signal || signal.aborted) return;
    setSaving(true);
    setFeedback(undefined);
    try {
      const updated = await services.updateTownEventSettings(input);
      if (signal.aborted) return;
      setSettings(updated);
      setFeedback('saved');
    } catch {
      if (!signal.aborted) setFeedback('saveFailed');
    } finally {
      if (!signal.aborted) setSaving(false);
    }
  }

  async function clearLog() {
    const signal = lifetime.current?.signal;
    if (clearing || !signal || signal.aborted) return;
    setClearing(true);
    setFeedback(undefined);
    try {
      await services.pluginCommand({
        pluginId: 'chat.town',
        method: 'clear-town-events',
      });
      if (!signal.aborted) setFeedback('cleared');
    } catch {
      if (!signal.aborted) setFeedback('clearFailed');
    } finally {
      if (!signal.aborted) setClearing(false);
    }
  }

  const messages = {
    saved: t('pluginDetail.townEventsSaved'),
    cleared: t('pluginDetail.townEventsCleared'),
    loadFailed: t('pluginDetail.townEventsLoadFailed'),
    saveFailed: t('pluginDetail.townEventsSaveFailed'),
    clearFailed: t('pluginDetail.townEventsClearFailed'),
  };

  return (
    <section className="plugin-detail-permission town-events" aria-labelledby="town-events">
      <h2 id="town-events">
        <ScrapbookIcon name="moments" fallback={Sparkles} />
        {t('pluginDetail.townEvents')}
      </h2>
      <p className="plugin-detail-note">{t('pluginDetail.townEventsHint')}</p>
      {loading && <p role="status">{t('pluginDetail.townEventsLoading')}</p>}
      {feedback && (
        <p role={feedback === 'saved' || feedback === 'cleared' ? 'status' : 'alert'}>
          {messages[feedback]}
        </p>
      )}
      {feedback === 'loadFailed' && (
        <Button disabled={saving} variant="outline" onClick={() => setRetry((value) => value + 1)}>
          {t('pluginDetail.townResidentsRetry')}
        </Button>
      )}
      {!loading && settings && feedback !== 'loadFailed' && (
        <div className="town-events-controls">
          <label className="town-events-toggle">
            <input
              type="checkbox"
              checked={settings.enabled}
              disabled={saving}
              onChange={(event) => void save({ enabled: event.currentTarget.checked })}
            />
            <span>{t('pluginDetail.townEventsToggle')}</span>
          </label>
          <label className="town-events-limit">
            <span>{t('pluginDetail.townEventsPolishLimit')}</span>
            <select
              aria-label={t('pluginDetail.townEventsPolishLimit')}
              value={settings.dailyPolishLimit}
              disabled={saving}
              onChange={(event) =>
                void save({ dailyPolishLimit: Number(event.currentTarget.value) })
              }
            >
              {TOWN_EVENT_DAILY_POLISH_LIMIT_OPTIONS.map((limit) => (
                <option key={limit} value={limit}>
                  {limit === 0
                    ? t('pluginDetail.townEventsPolishLimitZero')
                    : t('pluginDetail.townEventsPolishLimitCount', { count: limit })}
                </option>
              ))}
            </select>
          </label>
          <div>
            <Button disabled={clearing} variant="outline" onClick={() => void clearLog()}>
              {t('pluginDetail.townEventsClearLog')}
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
