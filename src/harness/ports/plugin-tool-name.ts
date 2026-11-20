import { createHash } from 'node:crypto';

/**
 * 插件工具的稳定命名空间：插件注册、内核调度、连接适配与持久化核对共用同一规则。
 * 依赖 Node.js 哈希，不放入共享层；作为内核端口供应用层、插件后台与基础设施引用。
 */
export function pluginToolNamespace(pluginId: string): string {
  return createHash('sha256').update(pluginId).digest('hex').slice(0, 16);
}

export function pluginToolName(pluginId: string, id: string): `plugin_${string}` {
  return `plugin_${pluginToolNamespace(pluginId)}_${id}`;
}
