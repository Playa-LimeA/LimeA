import type { PluginWindows } from '@limea/plugin-api/browser';
import type { PluginManagementApi } from '../../shared/contracts/plugin-management';
import type { PluginWindowView } from '../../shared/contracts/plugin-windows';

export function windowAccess(
  services: PluginManagementApi,
  pluginId: string,
  windows: PluginWindowView | undefined,
  language: string,
  visible: () => boolean,
): { windows?: PluginWindows } {
  const activationId = windows?.activationId;
  if (!activationId || !windows) return {};
  const ids = new Set(windows.items.map((w) => w.id));
  return {
    windows: {
      async open(windowId) {
        if (!visible() || document.hidden || !ids.has(windowId))
          throw Object.assign(new Error('unavailable'), { code: 'unavailable' });
        const reply = await services.openPluginWindow({
          pluginId,
          activationId,
          windowId,
          language: language.startsWith('zh') ? 'zh-CN' : 'en-US',
          theme: document.documentElement.dataset.theme === 'light' ? 'light' : 'dark',
        });
        if (!reply.ok) throw Object.assign(new Error(reply.code), { code: reply.code });
        return reply.value;
      },
    },
  };
}
