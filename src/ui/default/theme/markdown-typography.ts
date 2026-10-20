import {
  DEFAULT_MARKDOWN_TYPOGRAPHY,
  type MarkdownTypography,
} from '../../../shared/contracts/appearance.ts';

const VARIABLES = {
  fontSize: { name: '--ui-message-font-size', unit: 'px' },
  lineHeight: { name: '--ui-message-line-height', unit: '' },
  letterSpacing: { name: '--ui-tracking-prose', unit: 'em' },
  blockSpace: { name: '--ui-message-block-space', unit: 'px' },
  heading1Size: { name: '--ui-message-heading-1-size', unit: 'px' },
  heading2Size: { name: '--ui-message-heading-2-size', unit: 'px' },
  heading3Size: { name: '--ui-message-heading-3-6-size', unit: 'px' },
  headingSpaceBefore: { name: '--ui-message-heading-space-before', unit: 'px' },
  headingSpaceAfter: { name: '--ui-message-heading-space-after', unit: 'px' },
  strongWeight: { name: '--ui-message-strong-weight', unit: '' },
} as const satisfies Record<keyof MarkdownTypography, { name: string; unit: string }>;

function formatValue(value: number, unit: string): string {
  return `${Number(value.toFixed(3))}${unit}`;
}

// 与主题色一致：值等于默认值时移除内联变量，让 tokens.css 继续掌握默认排版。
export function applyMarkdownTypography(settings: MarkdownTypography): void {
  if (typeof document === 'undefined') return;
  const rootStyle = document.documentElement.style;
  for (const [key, variable] of Object.entries(VARIABLES) as [
    keyof MarkdownTypography,
    { name: string; unit: string },
  ][]) {
    const value = formatValue(settings[key], variable.unit);
    if (value === formatValue(DEFAULT_MARKDOWN_TYPOGRAPHY[key], variable.unit)) {
      rootStyle.removeProperty(variable.name);
    } else {
      rootStyle.setProperty(variable.name, value);
    }
  }
}
