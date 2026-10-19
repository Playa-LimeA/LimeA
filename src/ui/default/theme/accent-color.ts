import {
  DEFAULT_ACCENT_COLOR_ID,
  resolveAccentColor,
} from '../../../shared/contracts/appearance.ts';

// 把主题色三值写入文档根元素，tokens.css 里的同名变量默认值随之被覆盖。
// 选默认色时移除内联覆盖，让 CSS 回到文件里的默认值。
export function applyAccentColor(id: string): void {
  if (typeof document === 'undefined') return;
  const rootStyle = document.documentElement.style;
  if (id === DEFAULT_ACCENT_COLOR_ID) {
    rootStyle.removeProperty('--primary');
    rootStyle.removeProperty('--primary-foreground');
    rootStyle.removeProperty('--ring');
    return;
  }
  const color = resolveAccentColor(id);
  rootStyle.setProperty('--primary', color.primary);
  rootStyle.setProperty('--primary-foreground', color.foreground);
  rootStyle.setProperty('--ring', color.ring);
}
