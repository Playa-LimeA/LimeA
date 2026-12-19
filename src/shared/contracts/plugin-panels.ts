import { z } from 'zod';
import { CONVERSATION_MODES } from './conversation-mode.ts';
import { localAsset } from './plugin-common.ts';

export const pluginPanelDescriptorSchema = z
  .object({
    id: z
      .string()
      .min(1)
      .max(128)
      .regex(/^[a-z0-9][a-z0-9._-]*$/),
    name: z.string().trim().min(1).max(128),
    entry: localAsset.refine((value) => /\.m?js$/.test(value)),
    icon: localAsset.optional(),
    placement: z.enum(['miniGame', 'miniApp']),
    modes: z.array(z.enum(CONVERSATION_MODES)).min(1).max(4),
  })
  .strict();
/** 接口版本 13 起，面板可声明 tab，作为右侧工作区的独立标签打开。 */
export const workspaceTabPanelDescriptorSchema = pluginPanelDescriptorSchema.extend({
  placement: z.enum(['miniGame', 'miniApp', 'tab']),
});
export const PLUGIN_PANEL_PLACEMENTS = ['miniGame', 'miniApp', 'tab', 'teamOffice'] as const;
export type PluginPanelPlacement = (typeof PLUGIN_PANEL_PLACEMENTS)[number];
export const teamOfficePanelDescriptorSchema = workspaceTabPanelDescriptorSchema
  .extend({ placement: z.enum(PLUGIN_PANEL_PLACEMENTS) })
  .refine(
    (panel) =>
      panel.placement !== 'teamOffice' || (panel.modes.length === 1 && panel.modes[0] === 'group'),
    {
      path: ['modes'],
      message: 'teamOffice panels require only the group mode',
    },
  );
export type PluginPanelDescriptor = z.infer<typeof teamOfficePanelDescriptorSchema>;
export interface PluginPanelView extends PluginPanelDescriptor {
  tools?: { id: string; name: string; title: string }[];
  pluginId: string;
  windows?: import('./plugin-windows.ts').PluginWindowView;
  resourceBase: string;
}
