import { SPEECH_MAX_TEXT_CHARS } from '../../../../shared/contracts/speech.ts';
import type { TeamGroupMessage } from '../../../../shared/contracts/team-group.ts';

export interface GroupReadTarget {
  sessionId: string;
  messageId: string;
  /** 仅用于界面核对；朗读文字由后台按引用读取。 */
  text: string;
}

export interface GroupReaderRecord {
  roomId: string | null;
  /** 进入时已发布，或已处理过的回复。 */
  seen: Set<string>;
}

/**
 * 群聊自动朗读：只处理进入房间后新发布的成员回复，按房间时间线顺序返回。
 * 首次观察、切换房间或房间快照失活时重置基线，不朗读历史或离开期间积累的回复。
 */
export function collectGroupReads(
  record: GroupReaderRecord,
  roomId: string | null,
  messages: readonly TeamGroupMessage[] | undefined,
): { record: GroupReaderRecord; stop: boolean; reads: GroupReadTarget[] } {
  if (!roomId || !messages) {
    return {
      record: { roomId: null, seen: new Set() },
      stop: record.roomId !== null,
      reads: [],
    };
  }
  const published = messages.flatMap((message) =>
    message.replies.flatMap((reply) =>
      reply.status === 'completed' && reply.text?.trim() && reply.sessionId && reply.messageId
        ? [
            {
              id: reply.id,
              sessionId: reply.sessionId,
              messageId: reply.messageId,
              text: reply.text.slice(0, SPEECH_MAX_TEXT_CHARS),
            },
          ]
        : [],
    ),
  );
  if (record.roomId !== roomId) {
    return {
      record: { roomId, seen: new Set(published.map((r) => r.id)) },
      stop: record.roomId !== null,
      reads: [],
    };
  }
  const reads: GroupReadTarget[] = [];
  for (const reply of published) {
    if (record.seen.has(reply.id)) continue;
    record.seen.add(reply.id);
    reads.push({ sessionId: reply.sessionId, messageId: reply.messageId, text: reply.text });
  }
  return { record, stop: false, reads };
}
