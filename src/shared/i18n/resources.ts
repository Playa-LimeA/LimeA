import { zhCN } from './locales/zh-CN';
import { enUS } from './locales/en-US';
import { teamOnboardingZh, teamOnboardingEn } from './locales/team-onboarding';
import type { InterfaceLanguage } from '../contracts/interface-language';

export const resources = {
  'zh-CN': { shell: zhCN, teamOnboarding: teamOnboardingZh },
  'en-US': { shell: enUS, teamOnboarding: teamOnboardingEn },
} as const;

export { supportedLanguages } from '../contracts/interface-language';
export const fallbackLanguage = 'en-US';

export function resolveLanguage(language: string): InterfaceLanguage {
  return language.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en-US';
}
