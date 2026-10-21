import type { WebSearchProvider } from '@limea/plugin-api';
import { anysearchProvider } from './anysearch.js';
import { deepseekProvider } from './deepseek.js';

export interface BuiltinSearchProvider {
  provider: WebSearchProvider;
  /** 内置来源的默认地址；配置界面不展示，凭据按保存的地址解析。 */
  endpoint: string;
}

export const builtinSearchProviders: readonly BuiltinSearchProvider[] = [
  { provider: anysearchProvider, endpoint: 'https://api.anysearch.com/' },
  { provider: deepseekProvider, endpoint: 'https://api.deepseek.com/' },
];
