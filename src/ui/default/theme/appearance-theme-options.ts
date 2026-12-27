import type { TFunction } from 'i18next';
import { appearanceThemeSchema, type AppearanceTheme } from '../../../shared/contracts/appearance';

export const themeLabels = {
  dark: 'settings.colorSchemeDark',
  light: 'settings.colorSchemeLight',
  scrapbook: 'settings.colorSchemeScrapbook',
} as const satisfies Record<AppearanceTheme, string>;

export function getAppearanceThemeOptions(t: TFunction<'shell'>) {
  return appearanceThemeSchema.options.map((value) => ({ value, label: t(themeLabels[value]) }));
}
