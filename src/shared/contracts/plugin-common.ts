import { z } from 'zod';

export const pluginId = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[a-z0-9][a-z0-9._-]*$/);
export const localAsset = z
  .string()
  .min(1)
  .max(512)
  .refine(
    (v) =>
      !v.includes('\\') &&
      !v.startsWith('/') &&
      !v.includes(':') &&
      v.split('/').every((p) => p !== '' && p !== '.' && p !== '..'),
  );
// 声明式权限仅用于审计；宿主不据此执行运行时拦截。
export const pluginPermissionId = z.string().regex(/^[a-z][a-z0-9-]{0,31}:[a-z][a-z0-9-]{0,63}$/);
/** 市场层级由市场条目声明，插件包不能自证。 */
export const pluginTier = z.enum(['official', 'community']);
export type PluginTier = z.infer<typeof pluginTier>;
/** 市场分类；tools 为旧目录兼容值，界面统一归入 efficiency。 */
export const pluginCategories = [
  'games',
  'appearance',
  'efficiency',
  'social',
  'communication',
  'code',
  'design',
  'other',
] as const;
export const pluginCategory = z.enum([...pluginCategories, 'tools']);
export type PluginCategory = z.infer<typeof pluginCategory>;
