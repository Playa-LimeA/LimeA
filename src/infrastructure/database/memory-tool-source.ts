import type { MemoryWriteTool } from '../../shared/contracts/tools/memory.ts';

function unquote(value: string): string {
  const text = value.trim();
  const pairs = [
    ['“', '”'],
    ['「', '」'],
    ['『', '』'],
    ['"', '"'],
  ] as const;
  const quoted = pairs.some(([left, right]) => text.startsWith(left) && text.endsWith(right));
  return quoted ? text.slice(1, -1).trim() : text;
}

export function requestedMemoryWrite(
  message: string,
): { name: MemoryWriteTool; text: string } | null {
  const line = message.trim();
  if (!line || /[\r\n]/u.test(line)) return null;
  const replacement =
    /^(?:(?:请|帮我)\s*)?把([^，。！？]{1,80}?)(?:改成|改为|更正为)\s*[:：，,]?\s*(.+)$/u.exec(
      line,
    );
  const update =
    replacement && /记忆|偏好|记住的/u.test(replacement[1]!)
      ? replacement[2]
      : (/^(?:(?:请|帮我)\s*)?(?:更正|更新|修改)(?:这条|那条|刚才那条|我的)?(?:记忆|偏好)(?:为|成|[:：，,])\s*[:：，,]?\s*(.+)$/u.exec(
          line,
        )?.[1] ??
        /^(?:please\s+)?(?:update|change|correct)\s+(?:my\s+|that\s+|the\s+)?(?:memory|preference)\b.{0,80}?(?:\s+to\s+|[:：]\s*)(.+)$/iu.exec(
          line,
        )?.[1]);
  const remember =
    /^(?:(?:请|帮我)\s*)?记住(?:一下)?\s*[:：，,]?\s*(.+)$/u.exec(line) ??
    /^(?:please\s+)?remember\b(?:\s+that\b)?\s*[:：,]?\s*(.+)$/iu.exec(line);
  const text = unquote(update ?? remember?.[1] ?? '');
  if (!text || /^(?:一下|这条|那条|这些|以上|了吗)$|^[（(]|[?？]$/u.test(text)) return null;
  return { name: update ? 'UpdateMemory' : 'Remember', text };
}
