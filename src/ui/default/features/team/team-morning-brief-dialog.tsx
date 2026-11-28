import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { DesktopApi } from '../../../../shared/contracts/app';
import { Button } from '../../components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../components/ui/dialog';
import { Select } from '../../components/ui/select';
import { Switch } from '../../components/ui/switch';

type MorningBriefFrequency = 'weekdays' | 'daily';

export function MorningBriefWeatherAuthDialog({
  open,
  pending,
  onAllow,
  onDeny,
  onOpenChange,
}: {
  open: boolean;
  pending: boolean;
  onAllow: () => void;
  onDeny: () => void;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation('shell');
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent showCloseButton={!pending}>
        <DialogHeader>
          <DialogTitle>{t('chat.team.morningBrief.weatherAuthTitle')}</DialogTitle>
          <DialogDescription>
            {t('chat.team.morningBrief.weatherAuthDescription')}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button type="button" variant="outline" disabled={pending} onClick={onDeny}>
            {t('chat.team.morningBrief.weatherAuthDeny')}
          </Button>
          <Button type="button" disabled={pending} onClick={onAllow}>
            {t('chat.team.morningBrief.weatherAuthAllow')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function TeamMorningBriefDialog({
  open,
  onOpenChange,
  characterId,
  services,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  characterId: string;
  services: Pick<
    DesktopApi,
    'createAutomation' | 'getMorningBriefSettings' | 'saveMorningBriefSettings'
  >;
  onCreated: () => Promise<void> | void;
}) {
  const { t } = useTranslation('shell');
  const [frequency, setFrequency] = useState<MorningBriefFrequency>('weekdays');
  const [hour, setHour] = useState(8);
  const [minute, setMinute] = useState(30);
  const [includeWeather, setIncludeWeather] = useState(false);
  const [weatherAuthorized, setWeatherAuthorized] = useState(false);
  const [authDialogOpen, setAuthDialogOpen] = useState(false);
  const [authSaving, setAuthSaving] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setError(null);
    setFrequency('weekdays');
    setHour(8);
    setMinute(30);
    setAuthDialogOpen(false);
    void services
      .getMorningBriefSettings()
      .then((settings) => {
        if (!active) return;
        setWeatherAuthorized(settings.weatherSearchAuthorized);
        setIncludeWeather(settings.weatherSearchAuthorized);
      })
      .catch(() => {
        if (!active) return;
        setWeatherAuthorized(false);
        setIncludeWeather(false);
      });
    return () => {
      active = false;
    };
  }, [open, services]);

  const hourOptions = useMemo(
    () =>
      Array.from({ length: 24 }, (_, value) => ({
        value: String(value),
        label: String(value).padStart(2, '0'),
      })),
    [],
  );
  const minuteOptions = useMemo(
    () =>
      Array.from({ length: 12 }, (_, index) => index * 5).map((value) => ({
        value: String(value),
        label: String(value).padStart(2, '0'),
      })),
    [],
  );

  const handleWeatherToggle = (checked: boolean) => {
    if (!checked) {
      setIncludeWeather(false);
      return;
    }
    if (weatherAuthorized) {
      setIncludeWeather(true);
      return;
    }
    setAuthDialogOpen(true);
  };

  const handleAuthDecision = async (allow: boolean) => {
    setAuthSaving(true);
    setError(null);
    try {
      const saved = await services.saveMorningBriefSettings({
        weatherSearchAuthorized: allow,
      });
      setWeatherAuthorized(saved.weatherSearchAuthorized);
      setIncludeWeather(saved.weatherSearchAuthorized);
      setAuthDialogOpen(false);
    } catch {
      setError(t('settings.morningBriefWeatherFailed'));
    } finally {
      setAuthSaving(false);
    }
  };

  const handleSave = async () => {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      const cronExpr =
        frequency === 'weekdays' ? `${minute} ${hour} * * 1-5` : `${minute} ${hour} * * *`;
      await services.createAutomation({
        title: t('chat.team.morningBrief.defaultTitle'),
        prompt: t('chat.team.morningBrief.defaultPrompt'),
        cronExpr,
        recurring: true,
        origin: 'page',
        ownerCharacterId: characterId,
        presetKind: 'morning-brief',
        presetConfig: { includeWeather },
      });
      onOpenChange(false);
      await onCreated();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('chat.automations.actionFailed'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <Dialog open={open} onOpenChange={(next) => !saving && onOpenChange(next)}>
        <DialogContent showCloseButton={!saving}>
          <DialogHeader>
            <DialogTitle>{t('chat.team.morningBrief.dialogTitle')}</DialogTitle>
            <DialogDescription>{t('chat.team.morningBrief.dialogDescription')}</DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-4 py-1">
            <div className="flex items-center justify-between gap-3">
              <span className="text-sm font-medium">{t('chat.team.morningBrief.frequency')}</span>
              <Select<MorningBriefFrequency>
                aria-label={t('chat.team.morningBrief.frequency')}
                value={frequency}
                disabled={saving}
                onValueChange={setFrequency}
                options={[
                  { value: 'weekdays', label: t('chat.automations.frequency.weekdays') },
                  { value: 'daily', label: t('chat.automations.frequency.daily') },
                ]}
              />
            </div>
            <div className="flex items-center justify-between gap-3">
              <span className="text-sm font-medium">{t('chat.team.morningBrief.time')}</span>
              <div className="flex items-center gap-1.5">
                <Select
                  aria-label={t('chat.automations.form.hour')}
                  value={String(hour)}
                  disabled={saving}
                  onValueChange={(value) => setHour(Number(value))}
                  options={hourOptions}
                />
                <span aria-hidden="true">:</span>
                <Select
                  aria-label={t('chat.automations.form.minute')}
                  value={String(minute)}
                  disabled={saving}
                  onValueChange={(value) => setMinute(Number(value))}
                  options={minuteOptions}
                />
              </div>
            </div>
            <div className="flex items-center justify-between gap-3">
              <div className="flex flex-col gap-0.5">
                <span id="morning-brief-include-weather-label" className="text-sm font-medium">
                  {t('chat.team.morningBrief.includeWeather')}
                </span>
                <span
                  id="morning-brief-include-weather-hint"
                  className="text-xs text-muted-foreground"
                >
                  {t('chat.team.morningBrief.includeWeatherHint')}
                </span>
              </div>
              <Switch
                aria-labelledby="morning-brief-include-weather-label"
                aria-describedby="morning-brief-include-weather-hint"
                checked={includeWeather}
                disabled={saving}
                onCheckedChange={handleWeatherToggle}
              />
            </div>
            {error && (
              <p className="text-xs text-destructive" role="alert">
                {error}
              </p>
            )}
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={saving}
              onClick={() => onOpenChange(false)}
            >
              {t('chat.automations.cancel')}
            </Button>
            <Button type="button" disabled={saving} onClick={() => void handleSave()}>
              {t('chat.team.morningBrief.enable')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <MorningBriefWeatherAuthDialog
        open={authDialogOpen}
        pending={authSaving}
        onAllow={() => void handleAuthDecision(true)}
        onDeny={() => void handleAuthDecision(false)}
        onOpenChange={(next) => {
          if (!authSaving) setAuthDialogOpen(next);
        }}
      />
    </>
  );
}
