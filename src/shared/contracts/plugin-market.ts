import { z } from 'zod';
import { pluginTier } from './plugin-common.ts';
import type { PluginSettingsView } from './plugin-management';

const PLUGIN_MARKET_SLUG = 'Playa-LimeA/LimeA-Plugins';
export const PLUGIN_MARKET_REPOSITORY = `https://github.com/${PLUGIN_MARKET_SLUG}`;
export const PLUGIN_MARKET_GITCODE_REPOSITORY = `https://gitcode.com/${PLUGIN_MARKET_SLUG}`;
export const PLUGIN_MARKET_ROOT = `https://raw.githubusercontent.com/${PLUGIN_MARKET_SLUG}/main/`;
export const PLUGIN_MARKET_CATALOG = `https://api.github.com/repos/${PLUGIN_MARKET_SLUG}/contents/catalog.json?ref=main`;
// raw.gitcode.com 不支持二进制预览，插件包与图标统一走 API raw。
export const PLUGIN_MARKET_GITCODE_ROOT = `https://api.gitcode.com/api/v5/repos/${PLUGIN_MARKET_SLUG}/raw/`;
export const PLUGIN_MARKET_ROOTS: Record<
  import('./character-market').CharacterMarketSource,
  string
> = {
  github: PLUGIN_MARKET_ROOT,
  gitcode: PLUGIN_MARKET_GITCODE_ROOT,
};
export const PLUGIN_MARKET_CATALOGS: Record<
  import('./character-market').CharacterMarketSource,
  string
> = {
  github: PLUGIN_MARKET_CATALOG,
  gitcode: `${PLUGIN_MARKET_GITCODE_ROOT}catalog.json`,
};
export const pluginMarketCategories = [
  'games',
  'appearance',
  'efficiency',
  'social',
  'communication',
  'code',
  'design',
  'other',
] as const;
const id = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,127}$/);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const path = z
  .string()
  .max(240)
  .regex(/^[a-zA-Z0-9_./-]+$/)
  .refine((value) => value.split('/').every((part) => part && part !== '.' && part !== '..'));
const entry = z
  .object({
    id,
    name: z.string().trim().min(1).max(80),
    description: z.string().trim().min(1).max(2000),
    author: z.string().trim().min(1).max(80),
    version: z.string().min(1).max(64),
    hostVersion: z.string().min(1).max(128),
    // tools 仅用于兼容尚未刷新的旧目录；新条目改用 efficiency。
    category: z.enum([...pluginMarketCategories, 'tools']),
    tier: pluginTier.optional(),
    permissions: z.array(z.string().min(1).max(128)).max(64),
    archive: path.refine((value) => value.endsWith('.zip')),
    sha256: hash,
    icon: z
      .object({ path: path.refine((value) => /\.(png|webp|jpg)$/.test(value)), sha256: hash })
      .strict()
      .optional(),
  })
  .strict();
export const pluginMarketCatalogSchema = z
  .object({ version: z.literal(1), plugins: z.array(entry).max(500) })
  .strict()
  .superRefine((catalog, context) => {
    const ids = new Set<string>();
    for (const plugin of catalog.plugins) {
      if (ids.has(plugin.id)) context.addIssue({ code: 'custom', message: '插件标识重复' });
      ids.add(plugin.id);
    }
  });
export const pluginMarketSelectionSchema = z
  .object({ id, sha256: hash, update: z.boolean().optional() })
  .strict();
export type PluginMarketSelection = z.infer<typeof pluginMarketSelectionSchema>;
export type PluginMarketEntry = z.infer<typeof entry>;
export type PluginMarketItem = PluginMarketEntry & {
  compatible: boolean;
  installedVersion: string | null;
  installedStatus: PluginSettingsView['plugins'][number]['status'] | null;
  updateAvailable: boolean;
};
export interface PluginMarketApi {
  listPluginMarket(): Promise<PluginMarketItem[]>;
  getPluginMarketIcon(input: PluginMarketSelection): Promise<string | null>;
  installMarketPlugin(input: PluginMarketSelection): Promise<PluginSettingsView>;
}
