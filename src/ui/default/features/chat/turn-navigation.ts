import type { ChatMessage } from '../../../../shared/contracts/chat.ts';
import { findFinalAnswerIndex } from './message-events.ts';
import { getStandardAnswerParts } from './standard-process.ts';

export const TURN_PREVIEW_CHAR_LIMIT = 220;
const TURN_PREVIEW_PARAGRAPH_LIMIT = 2;

export interface ConversationTurn {
  messageId: string;
  messageIndex: number;
  userPreview: string;
  assistantPreview: string;
  isRunning: boolean;
}

/** 摘要是有界纯文本；不解析富文本，也不把工具参数或思考当作回复。 */
export function turnPreview(text: string): string {
  const paragraphs: string[] = [];
  for (const paragraph of text.split(/\n\s*\n/u)) {
    const normalized = paragraph.trim().replace(/\s+/gu, ' ');
    if (!normalized) continue;
    paragraphs.push(normalized);
    if (
      paragraphs.length === TURN_PREVIEW_PARAGRAPH_LIMIT ||
      paragraphs.join('\n').length > TURN_PREVIEW_CHAR_LIMIT
    )
      break;
  }
  const preview = paragraphs.join('\n');
  if (preview.length <= TURN_PREVIEW_CHAR_LIMIT) return preview;
  const prefix = preview.slice(0, TURN_PREVIEW_CHAR_LIMIT - 1).replace(/[\uD800-\uDBFF]$/u, '');
  return `${prefix.trimEnd()}…`;
}

/** 一条用户提问对应一个刻度；前插分页改变索引，但不改变消息身份。 */
export function conversationTurns(
  messages: readonly ChatMessage[],
  standard = false,
): ConversationTurn[] {
  const turns: ConversationTurn[] = [];
  for (const [messageIndex, message] of messages.entries()) {
    if (message.source === 'command-notification') continue;
    if (message.role === 'user') {
      turns.push({
        messageId: message.messageId,
        messageIndex,
        userPreview: turnPreview(message.content),
        assistantPreview: '',
        isRunning: false,
      });
      continue;
    }
    if (messages[messageIndex - 1]?.source === 'command-notification') continue;
    const turn = turns.at(-1);
    // 分页可能从一条助手消息开始，它不能借用下一轮提问的刻度。
    if (!turn) continue;
    const answer = standard
      ? getStandardAnswerParts(message)
          .map((part) => part.text)
          .join('\n\n')
      : message.parts[findFinalAnswerIndex(message.parts)]?.text;
    turn.assistantPreview = turnPreview(answer ?? '');
    turn.isRunning = message.status === 'partial';
  }
  return turns;
}

/** 使用虚拟列表的真实位置，滚动到长回复内部时仍标记其所属提问。 */
export function activeConversationTurn(
  turns: readonly ConversationTurn[],
  rows: readonly { index: number; start: number; size: number }[],
  scrollTop: number,
): string | null {
  const row = rows.find((item) => item.start + item.size > scrollTop) ?? rows.at(-1);
  if (!row || turns.length === 0) return null;
  let low = 0;
  let high = turns.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (turns[middle]!.messageIndex <= row.index) low = middle;
    else high = middle - 1;
  }
  return turns[low]!.messageIndex <= row.index ? turns[low]!.messageId : null;
}
