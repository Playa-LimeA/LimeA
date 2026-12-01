import { zhCN } from './locales/zh-CN';
import { enUS } from './locales/en-US';
import { teamOnboardingZh, teamOnboardingEn } from './locales/team-onboarding';

export const resources = {
  'zh-CN': { shell: zhCN, teamOnboarding: teamOnboardingZh },
  'en-US': { shell: enUS, teamOnboarding: teamOnboardingEn },
} as const;

export { resolveLanguage, supportedLanguages } from '../contracts/interface-language';
export const fallbackLanguage = 'en-US';
