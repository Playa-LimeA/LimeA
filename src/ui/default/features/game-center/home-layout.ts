/** 主屏网格的纯计算：按窗口尺寸给出每页行列、首页放得下的小组件，以及每页的图标范围。 */

export type WidgetId = 'clock' | 'continue' | 'companions';

export interface WidgetSpec {
  id: WidgetId;
  /** 占用的列数；行数固定为 2。 */
  columns: number;
  /** 空间不够时可收窄到的列数；“继续游戏”宁可变小也不消失。 */
  minColumns?: number;
}

/** 按优先级排列；放不下的小组件不出现，不挤压图标。 */
export const WIDGETS: readonly WidgetSpec[] = [
  { id: 'clock', columns: 2 },
  { id: 'continue', columns: 4, minColumns: 2 },
  { id: 'companions', columns: 2 },
];

export const WIDGET_ROWS = 2;

export interface HomeMetrics {
  /** 单个格子的宽高（含图标与名称）。 */
  cellWidth: number;
  cellHeight: number;
  /** 网格区域左右与上下的最小留白。 */
  paddingInline: number;
  paddingBlock: number;
  /** 列数上限：宽窗口下网格居中，不把图标摊到两边。 */
  maxColumns: number;
}

export interface HomeLayout {
  columns: number;
  rows: number;
  /** 首页实际放下的小组件。 */
  widgets: WidgetSpec[];
  /** 每页的图标下标范围 [start, end)。 */
  pages: Array<{ start: number; end: number }>;
}

export function computeHomeLayout(
  area: { width: number; height: number },
  count: number,
  metrics: HomeMetrics,
): HomeLayout {
  const columns = Math.min(
    metrics.maxColumns,
    Math.max(1, Math.floor((area.width - metrics.paddingInline * 2) / metrics.cellWidth)),
  );
  const rows = Math.max(
    1,
    Math.floor((area.height - metrics.paddingBlock * 2) / metrics.cellHeight),
  );

  // 小组件只在首页、且至少留出一行图标时出现。
  const widgets: WidgetSpec[] = [];
  if (rows > WIDGET_ROWS) {
    let used = 0;
    for (const widget of WIDGETS) {
      // 尺寸只取完整或最小两档，像 iPad 小组件一样不按剩余空间随意拉伸。
      const room = columns - used;
      const sizes = [
        widget.columns,
        widget.minColumns ?? widget.columns,
        Math.min(widget.columns, columns),
      ];
      const span = sizes.find((size) => size <= room);
      if (span === undefined || span <= 0) continue;
      widgets.push({ id: widget.id, columns: span });
      used += span;
    }
  }
  const widgetCells = widgets.reduce((sum, widget) => sum + widget.columns * WIDGET_ROWS, 0);
  const perPage = columns * rows;
  const firstPage = perPage - widgetCells;

  const pages: Array<{ start: number; end: number }> = [];
  let start = 0;
  do {
    const capacity = pages.length === 0 ? firstPage : perPage;
    const end = Math.min(count, start + capacity);
    pages.push({ start, end });
    start = end;
  } while (start < count);

  return { columns, rows, widgets, pages };
}
