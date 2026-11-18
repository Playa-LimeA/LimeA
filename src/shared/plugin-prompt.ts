import { composerMentionDisplayText } from './composer-mention.ts';

export interface PluginPromptDraft {
  label: string;
  content: string;
}

export function serializePluginPrompt(value: PluginPromptDraft): string | null {
  if (
    !value ||
    typeof value.label !== 'string' ||
    typeof value.content !== 'string' ||
    !value.label.trim() ||
    value.label.length > 40 ||
    [...value.label].some((char) => char.charCodeAt(0) < 32) ||
    !value.content.trim() ||
    value.content.length > 6000
  )
    return null;
  const content = value.content.replace(/\r\n?/g, '\n');
  return `:::limea-prompt ${JSON.stringify({ v: 1, label: value.label, length: content.length })}\n${content}\n:::`;
}

export interface PluginPromptBlock extends PluginPromptDraft {
  start: number;
  end: number;
  value: string;
}

/** 提示块只改变展示；按精确长度解析，正文不递归解释。围栏内始终保留原文。 */
export function pluginPromptBlocks(text: string): PluginPromptBlock[] {
  if (!text.includes(':::limea-prompt ')) return [];
  const blocks: PluginPromptBlock[] = [];
  let cursor = 0;
  let fence: { char: string; length: number } | undefined;
  while (cursor < text.length) {
    const newline = text.indexOf('\n', cursor);
    const end = newline < 0 ? text.length : newline;
    const line = text.slice(cursor, end);
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (marker) {
      const run = marker[1]!;
      if (!fence) fence = { char: run[0]!, length: run.length };
      else if (run[0] === fence.char && run.length >= fence.length && !marker[2]!.trim())
        fence = undefined;
    } else if (!fence && line.startsWith(':::limea-prompt ') && line.length <= 220) {
      try {
        const header = JSON.parse(line.slice(15)) as {
          v?: unknown;
          label?: unknown;
          length?: unknown;
        };
        if (
          header.v === 1 &&
          typeof header.label === 'string' &&
          Number.isInteger(header.length) &&
          typeof header.length === 'number' &&
          header.length > 0 &&
          header.length <= 6000
        ) {
          const bodyStart = end + 1;
          const bodyEnd = bodyStart + header.length;
          const blockEnd = bodyEnd + 4;
          const content = text.slice(bodyStart, bodyEnd);
          if (
            text.slice(bodyEnd, blockEnd) === '\n:::' &&
            (blockEnd === text.length || text[blockEnd] === '\n') &&
            serializePluginPrompt({ label: header.label, content })
          ) {
            blocks.push({
              start: cursor,
              end: blockEnd,
              label: header.label,
              content,
              value: text.slice(cursor, blockEnd),
            });
            cursor = blockEnd + 1;
            continue;
          }
        }
      } catch {
        /* 损坏的标记作为普通文本显示。 */
      }
    }
    cursor = end + 1;
  }
  return blocks;
}

export function appendPluginPrompt(existing: string, prompt: PluginPromptDraft): string | null {
  const block = serializePluginPrompt(prompt);
  if (!block) return null;
  if (pluginPromptBlocks(existing).some((entry) => entry.value === block)) return existing;
  const appended = `${existing}${existing && !existing.endsWith('\n') ? '\n' : ''}${block}\n`;
  return pluginPromptBlocks(appended).some((entry) => entry.value === block) ? appended : null;
}

/** 派生会话标题/摘要在截断前投影，消息正文和模型输入仍保存完整原文。 */
export function pluginPromptDisplayText(content: string): string {
  let result = '';
  let cursor = 0;
  for (const block of pluginPromptBlocks(content)) {
    result += content.slice(cursor, block.start) + block.label;
    cursor = block.end;
  }
  return composerMentionDisplayText(result + content.slice(cursor));
}
