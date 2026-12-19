import { staff, type World } from '../../../../../../shared/games/limea-world/world.ts';
import { plainChatText } from './chat-markup.ts';

type Note = { role: (typeof staff)[number]; text: string };
const sentences = new Intl.Segmenter('zh', { granularity: 'sentence' });
const characters = new Intl.Segmenter('zh', { granularity: 'grapheme' });

function excerpt(text: string) {
  const lines = Array.from(sentences.segment(plainChatText(text)), ({ segment }) =>
    segment.trim(),
  ).filter(Boolean);
  // 只摘录一句原话，优先保留分歧，其次是具体建议或经营依据。
  const line =
    lines.find((s) => /反对|不同意|不赞成|不建议|不支持|暂缓/.test(s)) ??
    lines.find((s) => /建议|预留|够本|回本|制作费|成本|工期|风险|^先/.test(s)) ??
    lines.find((s) => s.length >= 6) ??
    lines[0]!;
  const chars = Array.from(characters.segment(line), ({ segment }) => segment);
  return chars.length > 36 ? chars.slice(0, 35).join('') + '…' : line;
}

export function meetingSummary(
  messages: World['messages'],
): { subject: string; notes: Note[] } | null {
  const [owner, ...replies] = messages.filter((m) => m.room === 'meeting').slice(-1 - staff.length);
  if (owner?.role !== 'owner' || !owner.text.trim()) return null;
  const notes: Note[] = [];
  for (const [index, role] of staff.entries()) {
    const reply = replies[index];
    if (reply?.role !== role || reply.day !== owner.day || !reply.text.trim()) return null;
    notes.push({ role, text: excerpt(reply.text) });
  }
  return { subject: plainChatText(owner.text), notes };
}
