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
  const meeting = messages.filter((m) => m.room === 'meeting');
  const index = meeting.findLastIndex((m) => m.role === 'owner');
  const owner = meeting[index];
  if (!owner?.text.trim()) return null;
  const replies = meeting.slice(index + 1);
  if (replies.some((m) => m.day !== owner.day || !m.text.trim())) return null;
  const notes: Note[] = [];
  for (const [i, role] of staff.entries()) {
    const first = replies[i];
    if (first?.role !== role || first.followupFrom) return null;
    notes.push({ role, text: excerpt(first.text) });
  }
  // 只在完整的首轮之后接受有来源的补充。保留岗位顺序，摘录本人最后的意见。
  for (const reply of replies.slice(staff.length)) {
    const note = notes.find((n) => n.role === reply.role);
    if (!note || !reply.followupFrom || reply.followupFrom === reply.role) return null;
    note.text = excerpt(reply.text);
  }
  return { subject: plainChatText(owner.text), notes };
}
