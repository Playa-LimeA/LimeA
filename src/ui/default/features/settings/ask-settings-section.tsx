import { useEffect, useState } from 'react';
import { MessageCircleQuestion } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { DesktopApi } from '../../../../shared/contracts/app';
import {
  ASK_TIMEOUT_VALUES,
  askSettingsSchema,
  type AskSettings,
} from '../../../../shared/contracts/tools/ask';
import { Select } from '../../components/ui/select';
import { Button } from '../../components/ui/button';
export function AskSettingsSection({
  services,
}: {
  services: Pick<DesktopApi, 'getAskSettings' | 'saveAskSettings'>;
}) {
  const { t } = useTranslation('shell');
  const [settings, setSettings] = useState<AskSettings | null>(null);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let active = true;
    setFailed(false);
    void services
      .getAskSettings()
      .then((value) => {
        if (active) setSettings(value);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
    };
  }, [services, revision]);
  const save = async (value: string) => {
    setPending(true);
    setFailed(false);
    try {
      setSettings(
        await services.saveAskSettings(
          askSettingsSchema.parse({
            askAnswerTimeoutMs: value === 'unlimited' ? null : Number(value),
          }),
        ),
      );
    } catch {
      setFailed(true);
    } finally {
      setPending(false);
    }
  };
  return (
    <>
      <h2 className="settings-preference-heading">
        <MessageCircleQuestion aria-hidden="true" className="size-icon-md" />
        {t('ask.settingsSection')}
      </h2>
      <div className="settings-preference-group">
        <div className="command-setting-row">
          <div>
            <h3 id="ask-timeout-title">{t('ask.settingsTitle')}</h3>
            <p id="ask-timeout-description">{t('ask.settingsDescription')}</p>
          </div>
          <div className="command-setting-control">
            <Select
              value={
                settings?.askAnswerTimeoutMs === null
                  ? 'unlimited'
                  : String(settings?.askAnswerTimeoutMs ?? 60000)
              }
              disabled={pending || !settings}
              aria-labelledby="ask-timeout-title"
              aria-describedby="ask-timeout-description"
              onValueChange={(value) => {
                void save(value);
              }}
              options={[
                { value: 'unlimited', label: t('ask.unlimited') },
                ...ASK_TIMEOUT_VALUES.map((value) => ({
                  value: String(value),
                  label:
                    value < 60000
                      ? t('ask.seconds', { count: value / 1000 })
                      : t('ask.minutes', { count: value / 60000 }),
                })),
              ]}
            />
          </div>
        </div>
      </div>
      {failed && (
        <p className="command-setting-note" role="alert">
          {t('ask.settingsFailed')}
          <Button size="sm" variant="ghost" onClick={() => setRevision((value) => value + 1)}>
            {t('ask.retry')}
          </Button>
        </p>
      )}
    </>
  );
}
