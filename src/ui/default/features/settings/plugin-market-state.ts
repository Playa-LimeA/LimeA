import type { PluginMarketItem } from '../../../../shared/contracts/plugin-market.ts';
import type { PluginSettingsView } from '../../../../shared/contracts/plugin-management.ts';

/** 卡片和详情只按这个状态决定主操作，避免各处重复分支。 */
export type MarketItemState =
  'install' | 'update' | 'incompatible' | 'pending-restart' | 'disabled' | 'failed' | 'installed';

export type MarketTab = 'all' | 'installed' | 'updates';

export interface MarketFilter {
  query: string;
  tab: MarketTab;
  category: string;
}

export function marketItemState(item: PluginMarketItem): MarketItemState {
  if (item.installedStatus === 'pending-restart') return 'pending-restart';
  if (item.installedVersion && !item.updateAvailable)
    return item.installedStatus === 'disabled'
      ? 'disabled'
      : item.installedStatus === 'failed'
        ? 'failed'
        : 'installed';
  if (!item.compatible) return 'incompatible';
  return item.updateAvailable ? 'update' : 'install';
}

export function filterMarketItems(
  items: PluginMarketItem[],
  { query, tab, category }: MarketFilter,
): PluginMarketItem[] {
  const needle = query.trim().toLocaleLowerCase();
  return items.filter(
    (item) =>
      (tab === 'all' ||
        (tab === 'installed' ? Boolean(item.installedVersion) : item.updateAvailable)) &&
      (category === 'all' || item.category === category) &&
      `${item.name} ${item.description} ${item.author}`.toLocaleLowerCase().includes(needle),
  );
}

export function countUpdates(items: PluginMarketItem[]): number {
  return items.filter((item) => item.updateAvailable).length;
}

/** 安装、更新或启停后，用本地插件状态刷新市场条目。 */
export function mergeInstalledPlugins(
  items: PluginMarketItem[],
  settings: PluginSettingsView,
): PluginMarketItem[] {
  return items.map((entry) => {
    const local = settings.plugins.find((plugin) => plugin.id === entry.id);
    return local
      ? {
          ...entry,
          installedVersion: local.version,
          installedStatus: local.status,
          updateAvailable: entry.version === local.version ? false : entry.updateAvailable,
        }
      : entry;
  });
}

export type HostRange =
  | { kind: 'between'; min: string; max: string }
  | { kind: 'atLeast'; min: string }
  | { kind: 'raw'; value: string };

/** 只识别目录常用的 ">=a <b" 和 ">=a" 两种写法，其余原样显示。 */
export function parseHostRange(range: string): HostRange {
  const value = range.trim();
  const between = /^>=\s*([\w.-]+)\s+<\s*([\w.-]+)$/.exec(value);
  if (between?.[1] && between[2]) return { kind: 'between', min: between[1], max: between[2] };
  const atLeast = /^>=\s*([\w.-]+)$/.exec(value);
  if (atLeast?.[1]) return { kind: 'atLeast', min: atLeast[1] };
  return { kind: 'raw', value };
}
