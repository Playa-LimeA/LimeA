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
  const { dataset } = document.documentElement;
  dataset.theme = settings.colorScheme === 'dark' ? 'dark' : 'light';
  // 只在风格真正变化时通知背景层，调整字号等操作不会触发壁纸的卸载或重载。
  if (settings.colorScheme === 'scrapbook') {
    if (dataset.scrapbook !== 'true') dataset.scrapbook = 'true';
  } else if (dataset.scrapbook !== undefined) {
    delete dataset.scrapbook;
  }
  const colors = resolveThemeColors(settings);
  const defaults =
    settings.colorScheme === 'dark' ? DEFAULT_APPEARANCE_SETTINGS : DEFAULT_LIGHT_THEME_COLORS;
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
