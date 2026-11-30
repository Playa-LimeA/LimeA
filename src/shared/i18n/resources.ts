import { zhCN } from './locales/zh-CN';
import { enUS } from './locales/en-US';
import { teamOnboardingZh, teamOnboardingEn } from './locales/team-onboarding';

export const resources = {
  'zh-CN': { shell: zhCN, teamOnboarding: teamOnboardingZh },
  'en-US': { shell: enUS, teamOnboarding: teamOnboardingEn },
} as const;

export const supportedLanguages = ['zh-CN', 'en-US'] as const;
export const fallbackLanguage = 'en-US';

export function resolveLanguage(language: string): (typeof supportedLanguages)[number] {
  return language.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en-US';
}
