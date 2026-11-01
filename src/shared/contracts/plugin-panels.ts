import { z } from 'zod';
import { CONVERSATION_MODES } from './conversation-mode.ts';
import { localAsset } from './speech-channels.ts';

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
export type PluginPanelDescriptor = z.infer<typeof pluginPanelDescriptorSchema>;
export interface PluginPanelView extends PluginPanelDescriptor {
  tools?: { id: string; name: string; title: string }[];
  pluginId: string;
  resourceBase: string;
}
