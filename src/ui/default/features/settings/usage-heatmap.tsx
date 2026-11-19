import { cloneElement, useId, useMemo, useState } from 'react';
import { ActivityCalendar, type Activity, type ThemeInput } from 'react-activity-calendar';
import { useTranslation } from 'react-i18next';
import { useColorScheme } from '../../theme/use-theme';
import {
  buildHeatmapActivities,
  formatTokenCompact,
  HEATMAP_MODES,
  type HeatmapMode,
  type UsageDayPoint,
} from './usage-stats-view-model';

const USAGE_LEVEL_COLORS = [
  'color-mix(in oklch, var(--primary) 25%, var(--ui-usage-heat-base))',
  'color-mix(in oklch, var(--primary) 45%, var(--ui-usage-heat-base))',
  'color-mix(in oklch, var(--primary) 70%, var(--ui-usage-heat-base))',
  'var(--primary)',
];
const HEATMAP_COLORS = ['var(--muted)', ...USAGE_LEVEL_COLORS];
const HEATMAP_THEME: ThemeInput = { light: HEATMAP_COLORS, dark: HEATMAP_COLORS };

export function UsageHeatmap({ days }: { days: readonly UsageDayPoint[] }) {
  const { t, i18n } = useTranslation('shell');
  const titleId = useId();
  const colorScheme = useColorScheme();
  const locale = i18n.language;
  const [mode, setMode] = useState<HeatmapMode>('daily');
  const data = useMemo(() => buildHeatmapActivities(days, mode), [days, mode]);
  const monthLabels = useMemo(() => {
    const format = new Intl.DateTimeFormat(locale, { month: 'short' });
    return Array.from({ length: 12 }, (_, month) => format.format(new Date(2020, month, 1)));
  }, [locale]);
  const descriptions = useMemo(() => {
    const format = new Intl.DateTimeFormat(locale, { dateStyle: 'long' });
    const asDate = (iso: string) => new Date(`${iso}T00:00:00`);
    return new Map(
      data.map(({ date, count, week }) => {
        const label = week
          ? format.formatRange(asDate(week.start), asDate(week.end))
          : format.format(asDate(date));
        return [date, `${label} · ${formatTokenCompact(count)} token`];
      }),
    );
  }, [data, locale]);
  const describe = ({ date }: Activity) => descriptions.get(date) ?? date;

  return (
    <section className="usage-heatmap-section" aria-labelledby={titleId}>
      <div className="usage-heatmap-toolbar">
        <h3 className="usage-section-title" id={titleId}>
          {t('settings.usage_heatmapTitle')}
        </h3>
        <div className="usage-range-tabs" role="tablist" aria-labelledby={titleId}>
          {HEATMAP_MODES.map((option) => (
            <button
              key={option}
              type="button"
              role="tab"
              aria-selected={mode === option}
              className="usage-range-tab"
              data-selected={mode === option ? 'true' : undefined}
              onClick={() => setMode(option)}
            >
              {t(`settings.usage_heatmap_${option}`)}
            </button>
          ))}
        </div>
      </div>
      <div data-testid="usage-heatmap" className="usage-heatmap-calendar">
        <ActivityCalendar
          data={data}
          blockSize={11}
          blockMargin={4}
          blockRadius={2}
          fontSize={12}
          weekStart={0}
          showTotalCount={false}
          showColorLegend={false}
          colorScheme={colorScheme}
          style={{ minWidth: '100%' }}
          theme={HEATMAP_THEME}
          labels={{ months: monthLabels }}
          renderBlock={(block, activity) => {
            const description = describe(activity);
            return cloneElement(
              block,
              { role: 'img', 'aria-label': description },
              <title>{description}</title>,
            );
          }}
        />
        <div className="usage-heatmap-legend">
          {t('settings.usage_heatmapLess')}
          {USAGE_LEVEL_COLORS.map((color) => (
            <span key={color} className="usage-heatmap-swatch" style={{ backgroundColor: color }} />
          ))}
          {t('settings.usage_heatmapMore')}
        </div>
      </div>
    </section>
  );
}
