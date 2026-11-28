import { useImperativeHandle, type Ref, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, CalendarClock } from 'lucide-react';
import type { DesktopApi } from '../../../../shared/contracts/app';
import type { Automation } from '../../../../shared/contracts/automations.ts';
import { AUTOMATION_INTERVAL_MAX } from '../../../../shared/contracts/automations.ts';
import type { PermissionMode } from '../../../../shared/contracts/workspaces.ts';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Switch } from '../../components/ui/switch';
import { Textarea } from '../../components/ui/textarea';
import { Select } from '../../components/ui/select';
import { MorningBriefWeatherAuthDialog } from '../team/team-morning-brief-dialog';
import { computeAutomationNextRunAt } from '../../../../shared/automations/automation-cron.ts';
import {
  WEEKDAY_ORDER,
  buildCronExpr,
  builderScheduleFingerprint,
  builderScheduleRule,
  canVisualizeCronInAutomationEditor,
  describeAutomationCardSchedule,
  formatDateTime,
  parseCronToBuilder,
  type CronBuilderState,
  type CronFrequency,
  type CustomRepeatUnit,
} from './automation-format';

/** 模板/新建时的预填内容；frequency 对应 cron builder 的频率预设。 */
export interface AutomationDraft {
  title: string;
  prompt: string;
  frequency: CronFrequency;
  hour?: number | undefined;
  minute?: number | undefined;
  weekdays?: number[] | undefined;
  customUnit?: CustomRepeatUnit | undefined;
  customInterval?: number | undefined;
}

type EndKind = 'never' | 'runs' | 'date';

function draftBuilder(draft?: AutomationDraft, automation?: Automation | null): CronBuilderState {
  if (automation) {
    const builder = parseCronToBuilder(automation.cronExpr);
    if (automation.scheduleRule) {
      // 结构化规则优先回填：兼容 cron 表达不了的真实间隔。
      const rule = automation.scheduleRule;
      return {
        ...builder,
        frequency: 'custom',
        customUnit: rule.unit,
        customInterval: rule.interval,
        customWeekdays: rule.weekdays ?? [1],
        customMonthDays: rule.monthDays ?? [1],
        customMonth: rule.months?.[0] ?? builder.customMonth,
        customMonthlyMode: rule.monthlyMode ?? 'date',
        hour: rule.hour,
        minute: rule.minute,
      };
    }
    return builder;
  }
  const base = parseCronToBuilder('0 9 * * *');
  if (!draft) return base;
  return {
    ...base,
    frequency: draft.frequency,
    ...(draft.hour !== undefined ? { hour: draft.hour } : {}),
    ...(draft.minute !== undefined ? { minute: draft.minute } : {}),
    ...(draft.weekdays ? { weekdays: draft.weekdays, customWeekdays: draft.weekdays } : {}),
    ...(draft.customUnit ? { customUnit: draft.customUnit } : {}),
    ...(draft.customInterval ? { customInterval: draft.customInterval } : {}),
  };
}

function localDateEnd(value: string): number {
  const parsed = new Date(`${value}T23:59:59.999`);
  return Number.isNaN(parsed.getTime()) ? 0 : parsed.getTime();
}

/** 项目工作区在表单里只显示目录名；两种分隔符都认。 */
function workspaceWorkspaceLabel(root: string): string {
  const parts = root.split('\\').join('/').split('/');
  return parts[parts.length - 1] || root;
}

export function AutomationEdit({
  services,
  automation,
  creating,
  draft,
  now,
  active,
  onBack,
  leaveRef,
  onSaved,
}: {
  services: DesktopApi;
  automation: Automation | null;
  creating: boolean;
  draft?: AutomationDraft | undefined;
  now: number;
  active: boolean;
  onBack(): void;
  leaveRef: Ref<(next: () => void) => void>;
  onSaved(automation: Automation): void;
}) {
  const { t } = useTranslation('shell');
  const chatOrigin = automation?.origin === 'chat';
  const [title, setTitle] = useState(() => automation?.title ?? draft?.title ?? '');
  const [prompt, setPrompt] = useState(() => automation?.prompt ?? draft?.prompt ?? '');
  const [builder, setBuilder] = useState<CronBuilderState>(() => draftBuilder(draft, automation));
  // 有权威 scheduleRule 的任务（含 carrier 归一化产物）builder 都能表达；
  // 没有 rule 且 cron 无法无损反解析的（固定月日、#/L、未知表达式）才锁定调度。
  const scheduleLocked =
    chatOrigin ||
    automation?.lifecycleStatus === 'completed' ||
    automation?.lifecycleStatus === 'failed' ||
    (automation != null &&
      automation.scheduleRule == null &&
      !canVisualizeCronInAutomationEditor(automation.cronExpr));
  // 调度指纹快照：保存时值比较，未改就不重发（避免 nextRunAt 重算与间隔锚点漂移）。
  const initialScheduleFingerprint = useRef(
    automation || draft ? builderScheduleFingerprint(draftBuilder(draft, automation)) : '',
  );
  const [endKind, setEndKind] = useState<EndKind>(() => {
    if (automation?.maxRuns != null && !automation.recurring) return 'runs';
    if (automation?.endAt != null) return 'date';
    return 'never';
  });
  const [maxRuns, setMaxRuns] = useState(() => automation?.maxRuns ?? 5);
  const [endDate, setEndDate] = useState(() =>
    automation?.endAt
      ? new Date(automation.endAt).toISOString().slice(0, 10)
      : new Date(now + 30 * 86_400_000).toISOString().slice(0, 10),
  );
  const [permissionMode, setPermissionMode] = useState<PermissionMode>(
    () => automation?.permissionMode ?? 'auto',
  );
  const [workspaceId, setWorkspaceId] = useState<string>(() => automation?.workspaceId ?? '');
  const isMorningBrief = automation?.presetKind === 'morning-brief';
  const [includeWeather, setIncludeWeather] = useState<boolean>(
    () => automation?.presetConfig?.includeWeather ?? true,
  );
  const [weatherAuthorized, setWeatherAuthorized] = useState(false);
  const [weatherAuthOpen, setWeatherAuthOpen] = useState(false);
  const [weatherAuthSaving, setWeatherAuthSaving] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmLeave, setConfirmLeave] = useState<(() => void) | null>(null);
  const dirty = useRef(false);
  const [workspaces, setWorkspaces] = useState<
    { workspaceId: string; root: string; kind: string }[] | null
  >(null);

  useEffect(() => {
    if (!active || !isMorningBrief) return;
    let current = true;
    void services
      .getMorningBriefSettings()
      .then((settings) => {
        if (current) setWeatherAuthorized(settings.weatherSearchAuthorized);
      })
      .catch(() => {
        if (current) setWeatherAuthorized(false);
      });
    return () => {
      current = false;
    };
  }, [services, active, isMorningBrief]);

  useEffect(() => {
    if (!active || automation?.ownerCharacterId) return;
    let current = true;
    void services
      .getWorkspaces('work')
      .then((selection) => {
        if (current)
          setWorkspaces([
            selection.defaultWorkspace,
            ...selection.recent.filter(
              (item) => item.workspaceId !== selection.defaultWorkspace.workspaceId,
            ),
          ]);
      })
      .catch(() => {
        if (current) setWorkspaces([]);
      });
    return () => {
      current = false;
    };
  }, [services, active, automation?.ownerCharacterId]);

  const touch =
    <T,>(setter: (value: T) => void) =>
    (value: T) => {
      dirty.current = true;
      setConfirmLeave(null);
      setter(value);
    };

  const builderTouch = (patch: Partial<CronBuilderState>) => {
    dirty.current = true;
    setConfirmLeave(null);
    setBuilder((current) => ({ ...current, ...patch }));
  };

  const preview = useMemo(() => {
    const cronExpr = buildCronExpr(builder);
    const scheduleRule =
      builder.frequency === 'custom' && builder.customUnit
        ? builderScheduleRule(builder, now)
        : undefined;
    const nextRunAt = computeAutomationNextRunAt({ cronExpr, scheduleRule }, now);
    return {
      cronExpr,
      scheduleRule,
      nextRunAt,
      text: describeAutomationCardSchedule(
        {
          cronExpr,
          ...(scheduleRule ? { scheduleRule } : {}),
          recurring: true,
        },
        t,
      ),
    };
  }, [builder, now, t]);

  const validate = (): string | null => {
    if (!title.trim()) return t('chat.automations.error.titleRequired');
    if (!prompt.trim()) return t('chat.automations.error.promptRequired');
    if (!scheduleLocked && builder.frequency === 'custom' && builder.customUnit) {
      const interval = Math.floor(builder.customInterval);
      if (!Number.isInteger(interval) || interval < 1 || interval > AUTOMATION_INTERVAL_MAX)
        return t('chat.automations.error.intervalRange', { max: String(AUTOMATION_INTERVAL_MAX) });
    }
    const endsChanged =
      creating || JSON.stringify({ endKind, maxRuns, endDate }) !== initialEnds.current;
    if (
      endsChanged &&
      endKind === 'runs' &&
      (!Number.isInteger(maxRuns) || maxRuns < 1 || maxRuns > 1000)
    )
      return t('chat.automations.error.maxRunsRange');
    if (endsChanged && endKind === 'date') {
      const endAt = localDateEnd(endDate);
      if (!endAt || endAt <= now) return t('chat.automations.error.endDate');
    }
    return null;
  };

  const savingRef = useRef(false);
  const initialEnds = useRef(JSON.stringify({ endKind, maxRuns, endDate }));
  const save = async () => {
    if (savingRef.current) return;
    const problem = validate();
    if (problem) {
      setError(problem);
      return;
    }
    savingRef.current = true;
    setSaving(true);
    setError(null);
    try {
      // 自定义重复直传结构化规则（月度 weekday 等 cron 表达不了的语义不丢失）；
      // 预设频率用 cron 即可无损表达。锚点用当前时钟，与后台同机。
      const scheduleRule =
        !scheduleLocked && builder.frequency === 'custom'
          ? builderScheduleRule(builder, Date.now())
          : undefined;
      // 调度未变就不重发：nextRunAt 不重算，间隔规则的锚点不漂移。
      const scheduleChanged =
        !scheduleLocked &&
        builderScheduleFingerprint(builder) !== initialScheduleFingerprint.current;
      const endsInput =
        endKind === 'never'
          ? { recurring: true, maxRuns: null, endAt: null }
          : endKind === 'runs'
            ? { recurring: false, maxRuns, endAt: null }
            : { recurring: true, maxRuns: null, endAt: localDateEnd(endDate) };
      if (creating) {
        const created = await services.createAutomation({
          title: title.trim(),
          prompt: prompt.trim(),
          cronExpr: preview.cronExpr,
          ...(scheduleRule ? { scheduleRule } : {}),
          recurring: endsInput.recurring,
          ...(endsInput.maxRuns != null ? { maxRuns: endsInput.maxRuns } : {}),
          ...(endsInput.endAt != null ? { endAt: endsInput.endAt } : {}),
          ...(workspaceId ? { workspaceId } : { workspaceId: null }),
          permissionMode,
          origin: 'page',
        });
        dirty.current = false;
        onSaved(created);
        return;
      }
      const target = automation!;
      const updated = await services.updateAutomation(target.automationId, {
        ...(title.trim() !== target.title ? { title: title.trim() } : {}),
        ...(prompt.trim() !== target.prompt ? { prompt: prompt.trim() } : {}),
        ...(scheduleChanged
          ? { cronExpr: preview.cronExpr, scheduleRule: scheduleRule ?? null }
          : {}),
        ...(JSON.stringify({ endKind, maxRuns, endDate }) !== initialEnds.current ? endsInput : {}),
        ...(permissionMode !== target.permissionMode ? { permissionMode } : {}),
        ...(workspaceId !== (target.workspaceId ?? '') ? { workspaceId: workspaceId || null } : {}),
        ...(isMorningBrief && includeWeather !== (target.presetConfig?.includeWeather ?? true)
          ? { presetConfig: { includeWeather } }
          : {}),
      });
      dirty.current = false;
      onSaved(updated);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('chat.automations.actionFailed'));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  function requestLeave(next: () => void) {
    if (savingRef.current) return;
    if (dirty.current) setConfirmLeave(() => next);
    else next();
  }
  useImperativeHandle(leaveRef, () => requestLeave, []);
  const requestBack = () => requestLeave(onBack);

  return (
    <div className="automations-page">
      <div className="automations-content automations-edit">
        <Button
          className="automations-back"
          disabled={saving}
          onClick={requestBack}
          variant="ghost"
          size="sm"
        >
          <ArrowLeft />
          {t(creating ? 'chat.automations.back' : 'chat.automations.backToTask')}
        </Button>
        <header className="automations-header">
          <div>
            <h1>{t(creating ? 'chat.automations.createTitle' : 'chat.automations.editTask')}</h1>
            <p className="automations-subtitle">
              {creating ? t('chat.automations.editorHint') : automation?.title}
            </p>
          </div>
        </header>
        {confirmLeave && (
          <div className="automations-leave-banner" role="alert">
            <span>{t('chat.automations.unsaved')}</span>
            <Button disabled={saving} onClick={confirmLeave} size="sm" variant="ghost">
              {t('chat.automations.discard')}
            </Button>
            <Button onClick={() => setConfirmLeave(null)} size="sm">
              {t('chat.automations.keepEditing')}
            </Button>
          </div>
        )}
        <AutomationEditForm
          active={active}
          automation={automation}
          builder={builder}
          builderTouch={builderTouch}
          endDate={endDate}
          endKind={endKind}
          error={error}
          maxRuns={maxRuns}
          permissionMode={permissionMode}
          preview={preview}
          prompt={prompt}
          saving={saving}
          scheduleLocked={scheduleLocked}
          setEndDate={touch(setEndDate)}
          setEndKind={touch(setEndKind)}
          setMaxRuns={touch(setMaxRuns)}
          setPermissionMode={touch(setPermissionMode)}
          setPrompt={touch(setPrompt)}
          setTitle={touch(setTitle)}
          setWorkspaceId={touch(setWorkspaceId)}
          isMorningBrief={isMorningBrief}
          includeWeather={includeWeather}
          onToggleIncludeWeather={(checked) => {
            if (!checked) {
              touch(setIncludeWeather)(false);
              return;
            }
            if (weatherAuthorized) {
              touch(setIncludeWeather)(true);
              return;
            }
            setWeatherAuthOpen(true);
          }}
          title={title}
          workspaceId={workspaceId}
          workspaces={workspaces}
          onCancel={requestBack}
          onSave={() => void save()}
          t={t}
        />
        <MorningBriefWeatherAuthDialog
          open={weatherAuthOpen}
          pending={weatherAuthSaving}
          onAllow={() => {
            setWeatherAuthSaving(true);
            void services
              .saveMorningBriefSettings({ weatherSearchAuthorized: true })
              .then((saved) => {
                setWeatherAuthorized(saved.weatherSearchAuthorized);
                touch(setIncludeWeather)(saved.weatherSearchAuthorized);
                setWeatherAuthOpen(false);
              })
              .catch(() => {
                setError(t('settings.morningBriefWeatherFailed'));
              })
              .finally(() => setWeatherAuthSaving(false));
          }}
          onDeny={() => {
            setWeatherAuthSaving(true);
            void services
              .saveMorningBriefSettings({ weatherSearchAuthorized: false })
              .then((saved) => {
                setWeatherAuthorized(saved.weatherSearchAuthorized);
                touch(setIncludeWeather)(false);
                setWeatherAuthOpen(false);
              })
              .catch(() => {
                setError(t('settings.morningBriefWeatherFailed'));
              })
              .finally(() => setWeatherAuthSaving(false));
          }}
          onOpenChange={(next) => {
            if (!weatherAuthSaving) setWeatherAuthOpen(next);
          }}
        />
      </div>
    </div>
  );
}

type FormT = (key: string, values?: Record<string, string>) => string;

function AutomationEditForm(props: {
  active: boolean;
  automation: Automation | null;
  builder: CronBuilderState;
  builderTouch(patch: Partial<CronBuilderState>): void;
  title: string;
  prompt: string;
  setTitle(value: string): void;
  setPrompt(value: string): void;
  endKind: EndKind;
  setEndKind(value: EndKind): void;
  maxRuns: number;
  setMaxRuns(value: number): void;
  endDate: string;
  setEndDate(value: string): void;
  permissionMode: PermissionMode;
  setPermissionMode(value: PermissionMode): void;
  workspaceId: string;
  setWorkspaceId(value: string): void;
  isMorningBrief: boolean;
  includeWeather: boolean;
  onToggleIncludeWeather(checked: boolean): void;
  workspaces: { workspaceId: string; root: string; kind: string }[] | null;
  preview: { cronExpr: string; nextRunAt: number | null; text: string };
  scheduleLocked: boolean;
  saving: boolean;
  error: string | null;
  onSave(): void;
  onCancel(): void;
  t: FormT;
}) {
  const {
    automation,
    builder,
    builderTouch,
    title,
    prompt,
    setTitle,
    setPrompt,
    endKind,
    setEndKind,
    maxRuns,
    setMaxRuns,
    endDate,
    setEndDate,
    permissionMode,
    setPermissionMode,
    workspaceId,
    setWorkspaceId,
    isMorningBrief,
    includeWeather,
    onToggleIncludeWeather,
    workspaces,
    preview,
    scheduleLocked,
    saving,
    error,
    onSave,
    onCancel,
    t,
  } = props;
  void props.active;
  const hourOptions = useMemo(
    () =>
      Array.from({ length: 24 }, (_, value) => ({ value: String(value), label: String(value) })),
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
  const showsTimeOfDay =
    builder.frequency === 'daily' ||
    builder.frequency === 'weekdays' ||
    builder.frequency === 'weekly' ||
    builder.frequency === 'monthly' ||
    (builder.frequency === 'custom' &&
      (builder.customUnit === 'daily' ||
        builder.customUnit === 'weekly' ||
        builder.customUnit === 'monthly' ||
        builder.customUnit === 'yearly'));

  return (
    <form
      className="automations-form"
      onSubmit={(event) => {
        event.preventDefault();
        onSave();
      }}
    >
      <fieldset className="automations-form-section" disabled={saving}>
        <legend>{t('chat.automations.contentSection')}</legend>
        <label className="automations-field">
          <span>{t('chat.automations.form.title')}</span>
          <Input
            aria-label={t('chat.automations.form.title')}
            onChange={(event) => setTitle(event.currentTarget.value)}
            value={title}
          />
        </label>
        <label className="automations-field">
          <span>{t('chat.automations.form.prompt')}</span>
          <Textarea
            aria-label={t('chat.automations.form.prompt')}
            onChange={(event) => setPrompt(event.currentTarget.value)}
            placeholder={t('chat.automations.form.promptPlaceholder')}
            rows={4}
            value={prompt}
          />
        </label>
        {isMorningBrief && (
          <div className="automations-field flex items-center justify-between gap-3">
            <div>
              <span id="automation-edit-include-weather">
                {t('chat.team.morningBrief.includeWeather')}
              </span>
              <p className="text-xs text-muted-foreground">
                {t('chat.team.morningBrief.includeWeatherHint')}
              </p>
            </div>
            <Switch
              aria-labelledby="automation-edit-include-weather"
              checked={includeWeather}
              disabled={saving}
              onCheckedChange={onToggleIncludeWeather}
            />
          </div>
        )}
      </fieldset>
      <fieldset className="automations-form-section" disabled={saving}>
        <legend>{t('chat.automations.scheduleSection')}</legend>
        <fieldset className="automations-field automations-schedule">
          <legend>{t('chat.automations.form.schedule')}</legend>
          {scheduleLocked ? (
            <p className="automations-schedule-locked">
              <CalendarClock aria-hidden="true" />
              {t('chat.automations.form.scheduleLocked', {
                schedule: describeAutomationCardSchedule(automation!, t),
              })}
            </p>
          ) : (
            <>
              <div className="automations-schedule-row">
                <Select<CronFrequency>
                  aria-label={t('chat.automations.form.frequency')}
                  onValueChange={(value) => builderTouch({ frequency: value })}
                  options={[
                    { value: 'hourly', label: t('chat.automations.frequency.hourly') },
                    { value: 'daily', label: t('chat.automations.frequency.daily') },
                    { value: 'weekdays', label: t('chat.automations.frequency.weekdays') },
                    { value: 'weekly', label: t('chat.automations.frequency.weekly') },
                    { value: 'monthly', label: t('chat.automations.frequency.monthly') },
                    { value: 'custom', label: t('chat.automations.frequency.custom') },
                  ]}
                  value={builder.frequency}
                />
                {builder.frequency === 'hourly' ? (
                  <Select
                    aria-label={t('chat.automations.form.minute')}
                    onValueChange={(value) => builderTouch({ minute: Number(value) })}
                    options={minuteOptions}
                    value={String(builder.minute)}
                  />
                ) : showsTimeOfDay ? (
                  <>
                    <Select
                      aria-label={t('chat.automations.form.hour')}
                      onValueChange={(value) => builderTouch({ hour: Number(value) })}
                      options={hourOptions}
                      value={String(builder.hour)}
                    />
                    <span className="automations-time-sep">:</span>
                    <Select
                      aria-label={t('chat.automations.form.minute')}
                      onValueChange={(value) => builderTouch({ minute: Number(value) })}
                      options={minuteOptions}
                      value={String(builder.minute)}
                    />
                  </>
                ) : null}
              </div>

              {builder.frequency === 'weekly' && (
                <div
                  aria-label={t('chat.automations.form.weekdays')}
                  className="automations-weekdays"
                  role="group"
                >
                  {WEEKDAY_ORDER.map((day) => {
                    const checked = builder.weekdays.includes(day);
                    return (
                      <button
                        aria-pressed={checked}
                        className={`automations-weekday${checked ? ' is-active' : ''}`}
                        key={day}
                        onClick={() =>
                          builderTouch({
                            weekdays: checked
                              ? builder.weekdays.filter((item) => item !== day)
                              : [...builder.weekdays, day],
                          })
                        }
                        type="button"
                      >
                        {t(`chat.automations.weekday.${day}` as never)}
                      </button>
                    );
                  })}
                </div>
              )}
              {builder.frequency === 'monthly' && (
                <label className="automations-field automations-field-inline">
                  <span>{t('chat.automations.form.dayOfMonth')}</span>
                  <Input
                    max={31}
                    min={1}
                    onChange={(event) =>
                      builderTouch({ dayOfMonth: Number(event.currentTarget.value) })
                    }
                    type="number"
                    value={builder.dayOfMonth}
                  />
                </label>
              )}

              {builder.frequency === 'custom' && (
                <div className="automations-custom">
                  <div className="automations-schedule-row">
                    <Select<CustomRepeatUnit>
                      aria-label={t('chat.automations.form.customUnit')}
                      onValueChange={(value) => builderTouch({ customUnit: value })}
                      options={[
                        { value: 'minute', label: t('chat.automations.customRepeat.unit.minute') },
                        { value: 'hourly', label: t('chat.automations.customRepeat.unit.hour') },
                        { value: 'daily', label: t('chat.automations.customRepeat.unit.day') },
                        { value: 'weekly', label: t('chat.automations.customRepeat.unit.week') },
                        { value: 'monthly', label: t('chat.automations.customRepeat.unit.month') },
                        { value: 'yearly', label: t('chat.automations.customRepeat.unit.year') },
                      ]}
                      value={builder.customUnit}
                    />
                    <Input
                      aria-label={t('chat.automations.form.customInterval')}
                      max={AUTOMATION_INTERVAL_MAX}
                      min={1}
                      onChange={(event) =>
                        builderTouch({ customInterval: Number(event.currentTarget.value) })
                      }
                      type="number"
                      value={builder.customInterval}
                    />
                  </div>
                  {builder.customUnit === 'weekly' && (
                    <div
                      aria-label={t('chat.automations.form.weekdays')}
                      className="automations-weekdays"
                      role="group"
                    >
                      {WEEKDAY_ORDER.map((day) => {
                        const checked = builder.customWeekdays.includes(day);
                        return (
                          <button
                            aria-pressed={checked}
                            className={`automations-weekday${checked ? ' is-active' : ''}`}
                            key={day}
                            onClick={() =>
                              builderTouch({
                                customWeekdays: checked
                                  ? builder.customWeekdays.filter((item) => item !== day)
                                  : [...builder.customWeekdays, day],
                              })
                            }
                            type="button"
                          >
                            {t(`chat.automations.weekday.${day}` as never)}
                          </button>
                        );
                      })}
                    </div>
                  )}
                  {builder.customUnit === 'monthly' && (
                    <div className="automations-schedule-row">
                      <Select<'date' | 'weekday'>
                        aria-label={t('chat.automations.form.monthlyMode')}
                        onValueChange={(value) => builderTouch({ customMonthlyMode: value })}
                        options={[
                          { value: 'date', label: t('chat.automations.customRepeat.byDate') },
                          { value: 'weekday', label: t('chat.automations.customRepeat.byWeekday') },
                        ]}
                        value={builder.customMonthlyMode}
                      />
                      {builder.customMonthlyMode === 'date' && (
                        <Input
                          aria-label={t('chat.automations.form.monthDays')}
                          max={31}
                          min={1}
                          onChange={(event) =>
                            builderTouch({
                              customMonthDays: event.currentTarget.value
                                .split(',')
                                .map((piece) => Number(piece.trim()))
                                .filter(
                                  (value) => Number.isInteger(value) && value >= 1 && value <= 31,
                                ),
                            })
                          }
                          placeholder="1, 15"
                          value={builder.customMonthDays.join(',')}
                        />
                      )}
                    </div>
                  )}
                  {builder.customUnit === 'yearly' && (
                    <div className="automations-schedule-row">
                      <Select
                        aria-label={t('chat.automations.form.month')}
                        onValueChange={(value) => builderTouch({ customMonth: Number(value) })}
                        options={Array.from({ length: 12 }, (_, index) => ({
                          value: String(index + 1),
                          label: t(`chat.automations.month.${index + 1}` as never),
                        }))}
                        value={String(builder.customMonth)}
                      />
                      <Input
                        aria-label={t('chat.automations.form.dayOfMonth')}
                        max={31}
                        min={1}
                        onChange={(event) =>
                          builderTouch({ customMonthDays: [Number(event.currentTarget.value)] })
                        }
                        type="number"
                        value={builder.customMonthDays[0] ?? 1}
                      />
                    </div>
                  )}
                </div>
              )}
            </>
          )}
          <p className="automations-preview">
            <CalendarClock aria-hidden="true" />
            {scheduleLocked && automation
              ? describeAutomationCardSchedule(automation, t)
              : preview.text}
            {!scheduleLocked &&
              preview.nextRunAt != null &&
              ` · ${t('chat.automations.nextRun', { when: formatDateTime(preview.nextRunAt) })}`}
          </p>
        </fieldset>

        <fieldset
          className="automations-field"
          disabled={
            automation?.lifecycleStatus === 'completed' || automation?.lifecycleStatus === 'failed'
          }
        >
          <legend>{t('chat.automations.form.ends')}</legend>
          <div className="automations-schedule-row">
            <Select<EndKind>
              aria-label={t('chat.automations.form.ends')}
              onValueChange={setEndKind}
              options={[
                { value: 'never', label: t('chat.automations.customRepeat.neverEnds') },
                { value: 'runs', label: t('chat.automations.customRepeat.endsOption') },
                { value: 'date', label: t('chat.automations.form.endsOnDate') },
              ]}
              value={endKind}
            />
            {endKind === 'runs' && (
              <Input
                aria-label={t('chat.automations.form.maxRuns')}
                max={1000}
                min={1}
                onChange={(event) => setMaxRuns(Number(event.currentTarget.value))}
                type="number"
                value={maxRuns}
              />
            )}
            {endKind === 'date' && (
              <Input
                aria-label={t('chat.automations.form.endDate')}
                onChange={(event) => setEndDate(event.currentTarget.value)}
                type="date"
                value={endDate}
              />
            )}
          </div>
        </fieldset>
      </fieldset>
      {!automation?.ownerCharacterId && (
        <fieldset className="automations-form-section" disabled={saving}>
          <legend>{t('chat.automations.environmentSection')}</legend>
          <div className="automations-form-row">
            <label className="automations-field">
              <span>{t('chat.automations.form.permission')}</span>
              <Select<PermissionMode>
                aria-label={t('chat.automations.form.permission')}
                onValueChange={setPermissionMode}
                options={[
                  { value: 'request', label: t('chat.permission_request') },
                  { value: 'auto', label: t('chat.permission_auto') },
                  { value: 'full', label: t('chat.permission_full') },
                ]}
                value={permissionMode}
              />
            </label>
            {props.active && workspaces != null && (
              <label className="automations-field">
                <span>{t('chat.automations.form.workspace')}</span>
                <Select
                  aria-label={t('chat.automations.form.workspace')}
                  onValueChange={setWorkspaceId}
                  options={[
                    { value: '', label: t('chat.automations.workspace.default') },
                    ...workspaces.map((workspace) => ({
                      value: workspace.workspaceId,
                      label:
                        workspace.kind === 'project'
                          ? workspaceWorkspaceLabel(workspace.root)
                          : t('chat.automations.workspace.default'),
                    })),
                  ]}
                  value={workspaceId}
                />
              </label>
            )}
          </div>
        </fieldset>
      )}
      {error != null && (
        <p className="automations-action-error" role="alert">
          {error}
        </p>
      )}
      <div className="automations-form-actions">
        <Button disabled={saving} onClick={onCancel} type="button" variant="ghost">
          {t('chat.automations.cancel')}
        </Button>
        <Button disabled={saving} type="submit">
          {t('chat.automations.save')}
        </Button>
      </div>
    </form>
  );
}
