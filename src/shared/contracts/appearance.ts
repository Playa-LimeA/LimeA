import { z } from 'zod';

// 外观设置契约：预置主题色表是唯一事实源，主进程校验与渲染进程查表共用。
// primary 为主色，foreground 为压在主色上的文字色（亮色主色配深字、暗色主色配
// 浅字，保证对比度），ring 是 focus 环的亮一档配色。三个值成组写死，不做
// 运行时派生，切换后所见即所得。
export type AccentColorId = 'lime' | 'indigo' | 'azure' | 'amber' | 'rose' | 'mint';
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
  { id: 'rose', primary: '#e4657a', foreground: '#fff2f4', ring: '#efa3b0' },
  { id: 'mint', primary: '#4fc8b0', foreground: '#0a2620', ring: '#93e0d0' },
] as const satisfies readonly AccentColor[];

export const DEFAULT_ACCENT_COLOR_ID: AccentColorId = 'lime';

const accentColorIds = ACCENT_COLORS.map((color) => color.id) as [
  AccentColorId,
  ...AccentColorId[],
];

export const accentColorIdSchema = z.enum(accentColorIds);

export const appearanceSettingsSchema = z.object({ accentColorId: accentColorIdSchema }).strict();

export interface AppearanceSettings {
  accentColorId: AccentColorId;
}

export const DEFAULT_APPEARANCE_SETTINGS: AppearanceSettings = {
  accentColorId: DEFAULT_ACCENT_COLOR_ID,
};

// 未知 id（损坏的历史数据等）回退到默认青柠绿。
export function resolveAccentColor(id: string): AccentColor {
  return ACCENT_COLORS.find((color) => color.id === id) ?? limeAccent;
}
