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

// 把主题色三值写入文档根元素，tokens.css 里的同名变量默认值随之被覆盖。
// 选默认色时移除内联覆盖，让 CSS 回到文件里的默认值。
export function applyAccentColor(settings: AccentColorSettings): void {
  if (typeof document === 'undefined') return;
  const rootStyle = document.documentElement.style;
  if (settings.accentColorId === DEFAULT_ACCENT_COLOR_ID) {
    rootStyle.removeProperty('--primary');
    rootStyle.removeProperty('--primary-foreground');
    rootStyle.removeProperty('--ring');
    return;
  }
  const color = resolveAccentPalette(settings);
  rootStyle.setProperty('--primary', color.primary);
  rootStyle.setProperty('--primary-foreground', color.foreground);
  rootStyle.setProperty('--ring', color.ring);
}
