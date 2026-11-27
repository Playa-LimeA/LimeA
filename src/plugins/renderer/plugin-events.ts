type PluginChangeListener = (pluginId?: string) => void;
const listeners = new Set<PluginChangeListener>();
let channel: BroadcastChannel | undefined;
const channelName = 'limea-plugin-settings-changed';
function notifyLocal(pluginId?: string): void {
  for (const listener of listeners) listener(pluginId);
}
export function notifyPluginsChanged(pluginId?: string): void {
  notifyLocal(pluginId);
  const broadcaster = channel ?? new BroadcastChannel(channelName);
  broadcaster.postMessage(pluginId ?? null);
  if (broadcaster !== channel) broadcaster.close();
}
export function subscribePluginsChanged(listener: PluginChangeListener): () => void {
  listeners.add(listener);
  if (!channel) {
    channel = new BroadcastChannel(channelName);
    channel.onmessage = (event) =>
      notifyLocal(typeof event.data === 'string' ? event.data : undefined);
  }
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      channel?.close();
      channel = undefined;
    }
  };
}
