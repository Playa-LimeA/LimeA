import {
  DEFAULT_ACCENT_COLOR_ID,
  resolveAccentColor,
  type AccentColor,
  type AccentColorId,
} from '../../../shared/contracts/appearance.ts';

export interface AccentColorSettings {
  accentColorId: AccentColorId;
  customAccentColor: string;
}

type Rgb = [number, number, number];

// 预设色的最高档终点单独调色；只影响思考滑块，不改成功/警告等语义色。
const REASONING_PEAK_COLORS: Record<Exclude<AccentColorId, 'custom'>, string> = {
  lime: '#3b9de8',
  indigo: '#ac77e8',
  azure: '#8d80ea',
  amber: '#e57959',
  rose: '#b774dc',
  mint: '#589fea',
};
// 自定义色只做邻近色相偏移，保留彩度比例；灰色的彩度为零，因此仍然是灰阶。
const CUSTOM_REASONING_PEAK =
  'oklch(from var(--ui-reasoning-fill) clamp(0.58, calc(l - 0.05), 0.78) min(calc(c * 1.1), 0.2) calc(h + 30))';

const ACCENT_VARIABLES = [
  '--primary',
  '--primary-foreground',
  '--ui-accent-ring',
  '--ui-reasoning-peak',
  '--ui-reasoning-mark',
  '--ui-reasoning-mark-opacity',
];

function parseHex(value: string): Rgb {
  const hex = value.replace('#', '');
  return [
    Number.parseInt(hex.slice(0, 2), 16),
    Number.parseInt(hex.slice(2, 4), 16),
    Number.parseInt(hex.slice(4, 6), 16),
  ];
}

function toHex(rgb: Rgb): string {
  return `#${rgb.map((channel) => Math.round(channel).toString(16).padStart(2, '0')).join('')}`;
}

function channelLuminance(channel: number): number {
  const value = channel / 255;
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance(rgb: Rgb): number {
  const [r, g, b] = rgb.map(channelLuminance) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function lighten(rgb: Rgb, amount: number): Rgb {
  return rgb.map((channel) => channel + (255 - channel) * amount) as Rgb;
}

// 自定义重点色没有手写三元组：按对比度选深字或白字（#141414 与白色的临界亮度约
// 0.19），focus 环取同一色相提亮一档。
export function resolveAccentPalette(settings: AccentColorSettings): AccentColor {
  if (settings.accentColorId !== 'custom') return resolveAccentColor(settings.accentColorId);
  const rgb = parseHex(settings.customAccentColor);
  return {
    id: 'custom',
    primary: settings.customAccentColor,
    foreground: relativeLuminance(rgb) > 0.19 ? '#141414' : '#ffffff',
    ring: toHex(lighten(rgb, 0.32)),
  };
}

// 写入重点色与思考滑块派生色；后者只消费主题变量，不改组件状态或模型配置。
// 选默认色时移除内联覆盖，让 CSS 回到文件里的默认值。
export function applyAccentColor(settings: AccentColorSettings): void {
  if (typeof document === 'undefined') return;
  const rootStyle = document.documentElement.style;
  if (settings.accentColorId === DEFAULT_ACCENT_COLOR_ID) {
    for (const name of ACCENT_VARIABLES) rootStyle.removeProperty(name);
    return;
  }
  const color = resolveAccentPalette(settings);
  rootStyle.setProperty('--primary', color.primary);
  rootStyle.setProperty('--primary-foreground', color.foreground);
  rootStyle.setProperty('--ui-accent-ring', color.ring);
  rootStyle.setProperty(
    '--ui-reasoning-peak',
    settings.accentColorId === 'custom'
      ? CUSTOM_REASONING_PEAK
      : REASONING_PEAK_COLORS[settings.accentColorId],
  );
  // 刻度和粒子统一为白色；较亮的重点色提高不透明度，避免出现深色杂点。
  const bright = relativeLuminance(parseHex(color.primary)) > 0.55;
  rootStyle.setProperty('--ui-reasoning-mark', '#ffffff');
  rootStyle.setProperty('--ui-reasoning-mark-opacity', bright ? '0.5' : '0.35');
}
