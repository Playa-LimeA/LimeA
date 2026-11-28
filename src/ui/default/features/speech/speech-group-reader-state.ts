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
 * 首次观察（含切换房间）只记录已有回复，不朗读历史。
 */
export function collectGroupReads(
  record: GroupReaderRecord,
  roomId: string,
  messages: readonly TeamGroupMessage[] | undefined,
): { record: GroupReaderRecord; reads: GroupReadTarget[] } {
  const published = (messages ?? []).flatMap((message) =>
    message.replies.flatMap((reply) =>
      reply.status === 'completed' && reply.text?.trim() && reply.sessionId && reply.messageId
        ? [
            {
              id: reply.id,
              sessionId: reply.sessionId,
              messageId: reply.messageId,
              text: reply.text,
            },
          ]
        : [],
    ),
  );
  if (record.roomId !== roomId) {
    if (!messages) return { record: { roomId: null, seen: new Set() }, reads: [] };
    return { record: { roomId, seen: new Set(published.map((r) => r.id)) }, reads: [] };
  }
  const reads: GroupReadTarget[] = [];
  for (const reply of published) {
    if (record.seen.has(reply.id)) continue;
    record.seen.add(reply.id);
    reads.push({ sessionId: reply.sessionId, messageId: reply.messageId, text: reply.text });
  }
  return { record, reads };
}
