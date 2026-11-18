import type { ConversationMode } from '../../../../shared/contracts/conversation-mode.ts';
import type { PluginView } from '../../../../shared/contracts/plugin-management.ts';

export function composerPluginOptions(plugins: readonly PluginView[], mode?: ConversationMode) {
  if (!mode) return [];
  return plugins.flatMap((plugin) => {
    if (!plugin.enabled || plugin.status !== 'active') return [];
    const tools = plugin.tools?.filter((tool) => tool.registeredModes?.includes(mode));
    if (!tools?.length) return [];
    return [
      {
        kind: 'plugin' as const,
        id: `plugin:${plugin.id}`,
        name: plugin.id,
        label: plugin.name,
        description: plugin.page?.description || tools.map((tool) => tool.title).join(' · '),
        disabled: undefined,
      },
    ];
  });
}
