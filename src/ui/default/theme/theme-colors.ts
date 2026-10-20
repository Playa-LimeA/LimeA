import { DEFAULT_APPEARANCE_SETTINGS } from '../../../shared/contracts/appearance.ts';

const VARIABLES = {
  shellCanvasColor: {
    name: '--ui-theme-shell-canvas',
    fallback: DEFAULT_APPEARANCE_SETTINGS.shellCanvasColor,
  },
  backgroundColor: {
    name: '--ui-theme-background',
    fallback: DEFAULT_APPEARANCE_SETTINGS.backgroundColor,
  },
} as const;

// 只写 ui-theme-* 覆写变量：壁纸插件的 html[data-background-active] 规则仍能
// 把 --background / --shell-canvas 改成透明，不会被内联样式压住。
export function applyThemeColors(settings: {
  shellCanvasColor: string;
  backgroundColor: string;
}): void {
  if (typeof document === 'undefined') return;
  const rootStyle = document.documentElement.style;
  for (const [key, variable] of Object.entries(VARIABLES) as [
    keyof typeof VARIABLES,
    { name: string; fallback: string },
  ][]) {
    const value = settings[key].toLowerCase();
    if (value === variable.fallback) rootStyle.removeProperty(variable.name);
    else rootStyle.setProperty(variable.name, value);
  }
}
