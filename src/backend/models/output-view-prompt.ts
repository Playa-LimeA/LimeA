import type { OutputViewType } from '../../shared/contracts/output-view.ts';

/** 文案保存在 prompts；按模式只带入已开放类型的说明。 */
export function selectOutputViewPrompt(
  text: string | undefined,
  types: readonly OutputViewType[],
): string | undefined {
  if (!text || !types.length) return undefined;
  const [intro, ...sections] = text.split(/\r?\n(?=## )/);
  return [
    intro,
    ...sections.filter((section) =>
      types.some(
        (type) => section.startsWith(`## ${type}\n`) || section.startsWith(`## ${type}\r\n`),
      ),
    ),
  ]
    .join('\n')
    .trim();
}
