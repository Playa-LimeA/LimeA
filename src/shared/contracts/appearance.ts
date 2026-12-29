import { z } from 'zod';

// 外观设置契约：预置主题色表是唯一事实源，主进程校验与渲染进程查表共用。
// primary 为主色，foreground 为压在主色上的文字色（亮色主色配深字、暗色主色配
// 浅字，保证对比度），ring 是 focus 环的亮一档配色。预设三值成组写死；custom
// 由自定义色在运行时按亮度推导文字色与 focus 环。
export type AccentColorId = 'lime' | 'indigo' | 'azure' | 'amber' | 'rose' | 'mint' | 'custom';
export type AccentColor = { id: AccentColorId; primary: string; foreground: string; ring: string };

const limeAccent = {
  id: 'lime',
  primary: '#adeb78',
  foreground: '#1c2b12',
  ring: '#c9f59d',
} as const satisfies AccentColor;

export const ACCENT_COLORS = [
  limeAccent,
  { id: 'indigo', primary: '#4c65ca', foreground: '#f2f4ff', ring: '#7d92e2' },
  { id: 'azure', primary: '#4fb3e8', foreground: '#0d2230', ring: '#8ed2f2' },
  { id: 'amber', primary: '#e8a33d', foreground: '#2b1d08', ring: '#f2c47d' },
  { id: 'rose', primary: '#e4657a', foreground: '#321018', ring: '#efa3b0' },
  { id: 'mint', primary: '#4fc8b0', foreground: '#0a2620', ring: '#93e0d0' },
] as const satisfies readonly AccentColor[];

export const DEFAULT_ACCENT_COLOR_ID: AccentColorId = 'lime';
export const DEFAULT_CUSTOM_ACCENT_COLOR = limeAccent.primary;

const accentColorIds = ['lime', 'indigo', 'azure', 'amber', 'rose', 'mint', 'custom'] as [
  AccentColorId,
  ...AccentColorId[],
];

export const accentColorIdSchema = z.enum(accentColorIds);

export const DEFAULT_SHELL_CANVAS_COLOR = '#1d1d1d';
export const DEFAULT_BACKGROUND_COLOR = '#171717';
export const DEFAULT_PANEL_COLOR = '#121314';

// 外观选择包含固定配色的手账，系统和第三方控件只接收二值明暗模式。
export const appearanceThemeSchema = z.enum(['dark', 'light', 'scrapbook']);
export type AppearanceTheme = z.infer<typeof appearanceThemeSchema>;
export type ColorScheme = Exclude<AppearanceTheme, 'scrapbook'>;
export interface ThemeColors {
  shellCanvasColor: string;
  backgroundColor: string;
  panelColor: string;
}
export const DEFAULT_LIGHT_THEME_COLORS: ThemeColors = {
  shellCanvasColor: '#e8e9ec',
  backgroundColor: '#ffffff',
  panelColor: '#f6f7f9',
};
export const SCRAPBOOK_THEME_COLORS: ThemeColors = {
  shellCanvasColor: '#fffcf6',
  backgroundColor: '#fffcf6',
  panelColor: '#fffefb',
};

export const hexColorSchema = z.string().regex(/^#[0-9a-f]{6}$/i);

export type MarkdownStrongWeight = 400 | 500 | 600 | 700;

export interface MarkdownTypography {
  fontSize: number;
  lineHeight: number;
  letterSpacing: number;
  blockSpace: number;
  heading1Size: number;
  heading2Size: number;
  heading3Size: number;
  headingSpaceBefore: number;
  headingSpaceAfter: number;
  strongWeight: MarkdownStrongWeight;
}

export const DEFAULT_MARKDOWN_TYPOGRAPHY: MarkdownTypography = {
  fontSize: 16,
  lineHeight: 1.7,
  letterSpacing: 0,
  blockSpace: 16,
  heading1Size: 22,
  heading2Size: 18,
  heading3Size: 16,
  headingSpaceBefore: 28,
  headingSpaceAfter: 10,
  strongWeight: 600,
};

export const MARKDOWN_TYPOGRAPHY_LIMITS = {
  fontSize: { min: 12, max: 20, step: 1 },
  lineHeight: { min: 1.4, max: 2.2, step: 0.05 },
  letterSpacing: { min: -0.02, max: 0.1, step: 0.005 },
  blockSpace: { min: 8, max: 32, step: 2 },
  heading1Size: { min: 14, max: 28, step: 1 },
  heading2Size: { min: 13, max: 26, step: 1 },
  heading3Size: { min: 12, max: 22, step: 1 },
  headingSpaceBefore: { min: 8, max: 48, step: 2 },
  headingSpaceAfter: { min: 4, max: 32, step: 2 },
  strongWeight: { min: 400, max: 700, step: 100 },
} as const satisfies Record<keyof MarkdownTypography, { min: number; max: number; step: number }>;

export const markdownTypographySchema = z
  .object({
    fontSize: z
      .number()
      .min(MARKDOWN_TYPOGRAPHY_LIMITS.fontSize.min)
      .max(MARKDOWN_TYPOGRAPHY_LIMITS.fontSize.max)
      .default(DEFAULT_MARKDOWN_TYPOGRAPHY.fontSize),
    lineHeight: z
      .number()
      .min(MARKDOWN_TYPOGRAPHY_LIMITS.lineHeight.min)
      .max(MARKDOWN_TYPOGRAPHY_LIMITS.lineHeight.max)
      .default(DEFAULT_MARKDOWN_TYPOGRAPHY.lineHeight),
    letterSpacing: z
      .number()
      .min(MARKDOWN_TYPOGRAPHY_LIMITS.letterSpacing.min)
      .max(MARKDOWN_TYPOGRAPHY_LIMITS.letterSpacing.max)
      .default(DEFAULT_MARKDOWN_TYPOGRAPHY.letterSpacing),
    blockSpace: z
      .number()
      .min(MARKDOWN_TYPOGRAPHY_LIMITS.blockSpace.min)
      .max(MARKDOWN_TYPOGRAPHY_LIMITS.blockSpace.max)
      .default(DEFAULT_MARKDOWN_TYPOGRAPHY.blockSpace),
    heading1Size: z
      .number()
      .min(MARKDOWN_TYPOGRAPHY_LIMITS.heading1Size.min)
      .max(MARKDOWN_TYPOGRAPHY_LIMITS.heading1Size.max)
      .default(DEFAULT_MARKDOWN_TYPOGRAPHY.heading1Size),
    heading2Size: z
      .number()
      .min(MARKDOWN_TYPOGRAPHY_LIMITS.heading2Size.min)
      .max(MARKDOWN_TYPOGRAPHY_LIMITS.heading2Size.max)
      .default(DEFAULT_MARKDOWN_TYPOGRAPHY.heading2Size),
    heading3Size: z
      .number()
      .min(MARKDOWN_TYPOGRAPHY_LIMITS.heading3Size.min)
      .max(MARKDOWN_TYPOGRAPHY_LIMITS.heading3Size.max)
      .default(DEFAULT_MARKDOWN_TYPOGRAPHY.heading3Size),
    headingSpaceBefore: z
      .number()
      .min(MARKDOWN_TYPOGRAPHY_LIMITS.headingSpaceBefore.min)
      .max(MARKDOWN_TYPOGRAPHY_LIMITS.headingSpaceBefore.max)
      .default(DEFAULT_MARKDOWN_TYPOGRAPHY.headingSpaceBefore),
    headingSpaceAfter: z
      .number()
      .min(MARKDOWN_TYPOGRAPHY_LIMITS.headingSpaceAfter.min)
      .max(MARKDOWN_TYPOGRAPHY_LIMITS.headingSpaceAfter.max)
      .default(DEFAULT_MARKDOWN_TYPOGRAPHY.headingSpaceAfter),
    strongWeight: z
      .union([z.literal(400), z.literal(500), z.literal(600), z.literal(700)])
      .default(DEFAULT_MARKDOWN_TYPOGRAPHY.strongWeight),
  })
  .strict();

/** 按外观设置和首次启动使用的顺序排列。 */
export const processDensitySchema = z.enum(['compact', 'standard', 'detailed']);
export type ProcessDensity = z.infer<typeof processDensitySchema>;
const defaultProcessDensity: ProcessDensity = 'standard';
export const processAnimationSchema = z.enum(['grid', 'mobius', 'ring']);
export type ProcessAnimation = z.infer<typeof processAnimationSchema>;
const defaultProcessAnimation: ProcessAnimation = 'grid';

// 角色名同时是内置资源的文件名，默认角色排在首位。
export const DEFAULT_APP_ICON = 'DeepSeek';
export const APP_ICONS = [
  DEFAULT_APP_ICON,
  'GPT',
  'Claude',
  'Gemini',
  'Grok',
  'GLM',
  'Kimi',
  'Qwen',
  'MiniMax',
  'Muse',
  'MiMo',
  'Doubao',
] as const;
export type AppIcon = (typeof APP_ICONS)[number];

export const appearanceSettingsSchema = z
  .object({
    colorScheme: appearanceThemeSchema.default('dark'),
    // 旧版的 default 只在解析时兼容，保存时统一使用角色名。
    appIcon: z
      .enum([...APP_ICONS, 'default'])
      .transform((id) => (id === 'default' ? DEFAULT_APP_ICON : id))
      .default(DEFAULT_APP_ICON),
    accentColorId: accentColorIdSchema,
    customAccentColor: hexColorSchema.default(DEFAULT_CUSTOM_ACCENT_COLOR),
    shellCanvasColor: hexColorSchema.default(DEFAULT_SHELL_CANVAS_COLOR),
    backgroundColor: hexColorSchema.default(DEFAULT_BACKGROUND_COLOR),
    panelColor: hexColorSchema.default(DEFAULT_PANEL_COLOR),
    lightThemeColors: z
      .strictObject({
        shellCanvasColor: hexColorSchema.default(DEFAULT_LIGHT_THEME_COLORS.shellCanvasColor),
        backgroundColor: hexColorSchema.default(DEFAULT_LIGHT_THEME_COLORS.backgroundColor),
        panelColor: hexColorSchema.default(DEFAULT_LIGHT_THEME_COLORS.panelColor),
      })
      .default(() => ({ ...DEFAULT_LIGHT_THEME_COLORS })),
    markdownTypography: markdownTypographySchema.default(() => ({
      ...DEFAULT_MARKDOWN_TYPOGRAPHY,
    })),
    processDensity: processDensitySchema.default(defaultProcessDensity),
    processAnimation: processAnimationSchema.default(defaultProcessAnimation),
  })
  .strict();

export interface AppearanceSettings {
  colorScheme: AppearanceTheme;
  appIcon: AppIcon;
  accentColorId: AccentColorId;
  customAccentColor: string;
  shellCanvasColor: string;
  backgroundColor: string;
  panelColor: string;
  lightThemeColors: ThemeColors;
  markdownTypography: MarkdownTypography;
  processDensity: ProcessDensity;
  processAnimation: ProcessAnimation;
}

export const DEFAULT_APPEARANCE_SETTINGS: AppearanceSettings = {
  colorScheme: 'dark',
  appIcon: DEFAULT_APP_ICON,
  accentColorId: DEFAULT_ACCENT_COLOR_ID,
  customAccentColor: DEFAULT_CUSTOM_ACCENT_COLOR,
  shellCanvasColor: DEFAULT_SHELL_CANVAS_COLOR,
  backgroundColor: DEFAULT_BACKGROUND_COLOR,
  panelColor: DEFAULT_PANEL_COLOR,
  lightThemeColors: { ...DEFAULT_LIGHT_THEME_COLORS },
  markdownTypography: { ...DEFAULT_MARKDOWN_TYPOGRAPHY },
  processDensity: defaultProcessDensity,
  processAnimation: defaultProcessAnimation,
};

export function resolveThemeColors(settings: AppearanceSettings): ThemeColors {
  if (settings.colorScheme === 'scrapbook') return SCRAPBOOK_THEME_COLORS;
  return settings.colorScheme === 'light' ? settings.lightThemeColors : settings;
}

// 未知 id（损坏的历史数据等）回退到默认青柠绿。
export function resolveAccentColor(id: string): AccentColor {
  return ACCENT_COLORS.find((color) => color.id === id) ?? limeAccent;
}
