import { zhCN } from './locales/zh-CN';
import { enUS } from './locales/en-US';

export const resources = {
  'zh-CN': { shell: zhCN },
  'en-US': { shell: enUS },
} as const;

export const supportedLanguages = ['zh-CN', 'en-US'] as const;
export const fallbackLanguage = 'en-US';

export function resolveLanguage(language: string): (typeof supportedLanguages)[number] {
  return language.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en-US';
}
