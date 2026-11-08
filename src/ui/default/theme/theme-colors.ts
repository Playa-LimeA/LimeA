import {
  DEFAULT_APPEARANCE_SETTINGS,
  DEFAULT_LIGHT_THEME_COLORS,
  resolveThemeColors,
  type AppearanceSettings,
} from '../../../shared/contracts/appearance.ts';

const VARIABLES = {
  shellCanvasColor: {
    name: '--ui-theme-shell-canvas',
  },
  backgroundColor: {
    name: '--ui-theme-background',
  },
  panelColor: {
    name: '--ui-theme-panel',
  },
} as const;

// 只写 ui-theme-* 覆写变量，壁纸材质仍可把工作表面改成半透明。
export function applyThemeColors(settings: AppearanceSettings): void {
  if (typeof document === 'undefined') return;
  document.documentElement.dataset.theme = settings.colorScheme;
  const colors = resolveThemeColors(settings);
  const defaults =
    settings.colorScheme === 'light' ? DEFAULT_LIGHT_THEME_COLORS : DEFAULT_APPEARANCE_SETTINGS;
  const rootStyle = document.documentElement.style;
  for (const [key, variable] of Object.entries(VARIABLES) as [
    keyof typeof VARIABLES,
    { name: string },
  ][]) {
    const value = colors[key].toLowerCase();
    if (value === defaults[key]) rootStyle.removeProperty(variable.name);
    else rootStyle.setProperty(variable.name, value);
  }
}
