// 版本 1 搜索插件与已有调用方的兼容入口；安装与能力装载只有一份实现。
export {
  createAbilityPluginHost as createSearchPluginHost,
  inspectPlugin as inspectSearchPlugin,
  importPlugin as importSearchPlugin,
  pluginDataDirectory,
} from './plugin-host.ts';
export type {
  RegisteredSearchProvider,
  RegisteredSpeechProvider,
  PluginHostBridge,
} from './plugin-host.ts';
