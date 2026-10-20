// Token 活动热力图：52 周纯 DOM 自绘（GitHub 贡献图风格），支持每日/每周/累计三种模式。
// 网格与色阶算法在 usage-stats-view-model.ts，移植自 Cyrene 的 UsageStatsPanel。
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  buildHeatmap,
  filledRowsForValue,
  formatFullDate,
  formatTokenCompact,
  levelForValue,
  type UsageDayPoint,
} from './usage-stats-view-model.ts';

const HEATMAP_MODES = ['daily', 'weekly', 'cumulative'] as const;
type HeatmapMode = (typeof HEATMAP_MODES)[number];

interface DisplayCell {
  key: string;
  iso: string;
  level: 0 | 1 | 2 | 3 | 4;
  hasUsage: boolean;
  /** 每日模式下单格 tooltip；周/累计模式整列共享一列 tooltip。 */
  title: string;
}

interface DisplayColumn {
  key: string;
  cells: DisplayCell[];
  tooltip: string | null;
}

export function UsageHeatmap({ days }: { days: readonly UsageDayPoint[] }) {
  const { t, i18n } = useTranslation('shell');
  const locale = i18n.language;
  const [mode, setMode] = useState<HeatmapMode>('daily');
  const heat = useMemo(() => buildHeatmap(days, locale), [days, locale]);

  // 周/累计模式重算列色阶：一列自底向上填充 filledRows 行。
  const displayColumns = useMemo<DisplayColumn[]>(() => {
    if (mode === 'daily')
      return heat.columns.map((column) => ({
        key: column.key,
        tooltip: null,
        cells: column.cells.map((cell) => ({
          key: cell.key,
          iso: cell.iso,
          level: cell.level,
          hasUsage: cell.hasUsage,
          title: cell.hasUsage
            ? `${formatFullDate(locale, cell.iso)}：${formatTokenCompact(cell.tokens)} token`
            : formatFullDate(locale, cell.iso),
        })),
      }));
    const values =
      mode === 'weekly'
        ? heat.columns.map((column) => column.weeklyTokens)
        : heat.columns.reduce<number[]>((acc, column) => {
            acc.push((acc.at(-1) ?? 0) + column.weeklyTokens);
            return acc;
          }, []);
    const max = Math.max(0, ...values);
    return heat.columns.map((column, index) => {
      const value = values[index] ?? 0;
      const filled = filledRowsForValue(value, max);
      const level = levelForValue(value, max);
      const rangeStart = column.cells[0]?.iso ?? '';
      const rangeEnd = column.cells.at(-1)?.iso ?? '';
      return {
        key: column.key,
        tooltip: `${formatFullDate(locale, rangeStart)} ~ ${formatFullDate(locale, rangeEnd)}：${formatTokenCompact(value)} token`,
        cells: column.cells.map((cell, offset) => ({
          key: cell.key,
          iso: cell.iso,
          level: offset >= 7 - filled ? level : 0,
          hasUsage: offset >= 7 - filled && value > 0,
          title: `${formatFullDate(locale, cell.iso)}：0 token`,
        })),
      };
    });
  }, [heat, mode, locale]);

  return (
    <section className="usage-heatmap-section">
      <div className="usage-heatmap-toolbar">
        <h3 className="usage-section-title">{t('settings.usage_heatmapTitle')}</h3>
        <div
          className="usage-range-tabs"
          role="tablist"
          aria-label={t('settings.usage_heatmapTitle')}
        >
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
      <div className="usage-heatmap-scroll">
        <div className="usage-heatmap-grid" data-testid="usage-heatmap">
          {displayColumns.map((column) => (
            <div
              key={column.key}
              className={`usage-heatmap-column ${mode !== 'daily' ? 'is-column-hover' : ''}`}
              title={column.tooltip ?? undefined}
            >
              {column.cells.map((cell) => (
                <span
                  key={cell.key}
                  className={`usage-heat-cell usage-heat-cell--level-${cell.level} ${cell.hasUsage ? 'usage-heat-cell--used' : ''}`}
                  title={mode === 'daily' ? cell.title : undefined}
                />
              ))}
            </div>
          ))}
        </div>
        <div className="usage-heatmap-months">
          {heat.monthLabels.map((label) => (
            <span
              key={label.key}
              className="usage-heatmap-month"
              style={{ gridColumn: `span ${label.span}` }}
            >
              {label.hidden ? '' : label.label}
            </span>
          ))}
        </div>
      </div>
      <div className="usage-heatmap-legend" aria-hidden="true">
        <span className="usage-heatmap-legend-text">{t('settings.usage_heatmapLess')}</span>
        {[0, 1, 2, 3, 4].map((level) => (
          <span key={level} className={`usage-heat-cell usage-heat-cell--level-${level}`} />
        ))}
        <span className="usage-heatmap-legend-text">{t('settings.usage_heatmapMore')}</span>
      </div>
    </section>
  );
}
