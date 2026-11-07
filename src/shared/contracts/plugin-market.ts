import { z } from 'zod';
import type { PluginSettingsView } from './plugin-management';

export const PLUGIN_MARKET_REPOSITORY = 'https://github.com/Playa-LimeA/LimeA-Plugins';
export const PLUGIN_MARKET_ROOT =
  'https://raw.githubusercontent.com/Playa-LimeA/LimeA-Plugins/main/';
export const PLUGIN_MARKET_CATALOG =
  'https://api.github.com/repos/Playa-LimeA/LimeA-Plugins/contents/catalog.json?ref=main';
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
    category: z.enum(['games', 'appearance', 'tools', 'other']),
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
