import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { DesktopApi } from '../../../../shared/contracts/app';
import type { MorningBriefSettings } from '../../../../shared/contracts/automations';
import { Button } from '../../components/ui/button';
import { Switch } from '../../components/ui/switch';

export function MorningBriefSettingsSection({
  services,
}: {
  services: Pick<DesktopApi, 'getMorningBriefSettings' | 'saveMorningBriefSettings'>;
}) {
  const { t } = useTranslation('shell');
  const [settings, setSettings] = useState<MorningBriefSettings | null>(null);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    let active = true;
    setFailed(false);
    void services
      .getMorningBriefSettings()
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

  const toggle = async (authorized: boolean) => {
    setPending(true);
    setFailed(false);
    try {
      setSettings(
        await services.saveMorningBriefSettings({
          weatherSearchAuthorized: authorized,
        }),
      );
    } catch {
      setFailed(true);
    } finally {
      setPending(false);
    }
  };

  return (
    <div className="command-setting-row">
      <div>
        <h3 id="morning-brief-weather-title">{t('settings.morningBriefWeatherTitle')}</h3>
        <p id="morning-brief-weather-description">{t('settings.morningBriefWeatherDescription')}</p>
        {failed && (
          <p className="command-setting-note" role="alert">
            {t('settings.morningBriefWeatherFailed')}
            <Button size="sm" variant="ghost" onClick={() => setRevision((value) => value + 1)}>
              {t('ask.retry')}
            </Button>
          </p>
        )}
      </div>
      <div className="command-setting-control">
        <Switch
          aria-labelledby="morning-brief-weather-title"
          aria-describedby="morning-brief-weather-description"
          checked={settings?.weatherSearchAuthorized ?? false}
          disabled={pending || !settings}
          onCheckedChange={(checked) => {
            void toggle(checked);
          }}
        />
      </div>
    </div>
  );
}
