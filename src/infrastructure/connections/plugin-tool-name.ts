import { createHash } from 'node:crypto';

/** Stable plugin namespace; shared by registration and trusted persistence checks. */
export function pluginToolName(pluginId: string, id: string): `plugin_${string}` {
  return `plugin_${createHash('sha256').update(pluginId).digest('hex').slice(0, 16)}_${id}`;
}
