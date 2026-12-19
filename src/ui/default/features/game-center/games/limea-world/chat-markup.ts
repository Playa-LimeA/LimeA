type Block =
  | { tag: 'p' | 'h1' | 'h2' | 'h3' | 'blockquote'; text: string }
  | { tag: 'ol' | 'ul'; start: number | undefined; items: string[] };

export const bold = /\*\*([^\s*][^*\n]*)\*\*/g;

// 聊天只识别行首的标题、列表和内置引用。其余内容（含表格、图片和 HTML）保留为文字。
export function chatBlocks(text: string) {
  const blocks: Block[] = [];
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  for (const [index, line] of lines.entries()) {
    if (!line.trim()) continue;
    const last = blocks.at(-1);
    const heading = /^ {0,3}(#{1,3})[ \t]+(\S.*)$/.exec(line);
    const item = /^ {0,3}(?:(\d{1,9})\.|-)[ \t]+(\S.*)$/.exec(line);
    if (heading) {
      const depth = heading[1]!.length;
      blocks.push({ tag: depth === 1 ? 'h1' : depth === 2 ? 'h2' : 'h3', text: heading[2]! });
    } else if (item) {
      const tag = item[1] ? 'ol' : 'ul';
      if (last?.tag === tag) last.items.push(item[2]!);
      else blocks.push({ tag, start: item[1] ? Number(item[1]) : undefined, items: [item[2]!] });
    } else if (index === 0 && /^> .+ · .+/.test(line)) {
      blocks.push({ tag: 'blockquote', text: line.slice(2) });
    } else if (last?.tag === 'p' && lines[index - 1]?.trim()) {
      last.text += '\n' + line;
    } else {
      blocks.push({ tag: 'p', text: line });
    }
  }
  return blocks;
}

export function plainChatText(text: string) {
  return chatBlocks(text)
    .flatMap((block, _, all) => {
      if (block.tag === 'blockquote' && all.length > 1) return [];
      return 'items' in block ? block.items : [block.text];
    })
    .join('\n')
    .replace(bold, '$1');
}
