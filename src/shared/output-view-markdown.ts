import { marked, type Token } from 'marked';
import { parseOutputView, type OutputView } from './contracts/output-view.ts';

/** 只检查解析器已经识别的顶层代码块，不自行解析 Markdown，也不接受自动补齐的围栏。 */
export function outputViewCode(token: Token): { code: string; closed: boolean } | null {
  if (token.type !== 'code' || token.lang?.trim() !== 'limea-view') return null;
  const lines = token.raw.replace(/\r\n?/g, '\n').trimEnd().split('\n');
  const opening = /^ {0,3}(`{3,}|~{3,})limea-view[\t ]*$/.exec(lines[0] ?? '');
  if (!opening) return null;
  const closing = /^ {0,3}(`{3,}|~{3,})[\t ]*$/.exec(lines.at(-1) ?? '');
  return {
    code: token.text,
    closed:
      lines.length > 1 &&
      Boolean(
        closing && closing[1]![0] === opening[1]![0] && closing[1]!.length >= opening[1]!.length,
      ),
  };
}

export function readOutputViewBlock(raw: string): ReturnType<typeof outputViewCode> {
  if (!raw.includes('limea-view')) return null;
  const tokens = marked
    .lexer(raw)
    .filter((token) => token.type !== 'space' && token.type !== 'def');
  return tokens.length === 1 ? outputViewCode(tokens[0]!) : null;
}

/** 字段是纯文本；转回 Markdown 时必须转义，不能让字段内容成为新的代码块或链接。 */
function escapeText(value: string): string {
  return value.replace(/\s+/g, ' ').replace(/[\\`*_[\]{}()#+.!|<>~-]/g, '\\$&');
}
export function outputViewToMarkdown(view: OutputView): string {
  const lines = [`**${escapeText(view.title)}**`, ''];
  for (const item of view.items) {
    if (view.type === 'distribution' && 'value' in item)
      lines.push(`- ${escapeText(item.label)}：${item.value} ${escapeText(view.unit)}`);
    else if ('title' in item) {
      const label = 'label' in item ? `${escapeText(item.label)} · ` : '';
      lines.push(`- ${label}**${escapeText(item.title)}**：${escapeText(item.description)}`);
      if (item.source) lines.push(`  [${escapeText(item.source.label)}](<${item.source.url}>)`);
    }
  }
  if (view.caption) lines.push('', escapeText(view.caption));
  return lines.join('\n');
}

/** 复制、朗读和后续文本导出共享此入口；原始持久正文与模型历史不改变。 */
export function outputViewsToMarkdown(markdown: string): string {
  if (!markdown.includes('limea-view')) return markdown;
  let changed = false;
  const converted = marked
    .lexer(markdown)
    .map((token) => {
      const block = outputViewCode(token);
      const view = block?.closed ? parseOutputView(block.code) : null;
      if (!view) return token.raw;
      changed = true;
      return `${outputViewToMarkdown(view)}\n\n`;
    })
    .join('');
  return changed ? converted : markdown;
}
