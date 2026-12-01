import type { ChatMessagePart } from './contracts/chat.ts';

/** 尾部仍是工具、推理或截断内容时，较早的说明不作为最终答复。 */
export function findFinalAnswerIndex(
  parts: readonly ChatMessagePart[],
  steers: readonly { beforePartOrdinal: number | null }[] = [],
): number {
  const index = parts.findLastIndex(
    (part) =>
      part.kind !== 'search' &&
      (part.kind === 'tool' || part.text.trim() || part.state === 'truncated'),
  );
  const part = parts[index];
  if (part?.kind !== 'text' || !part.text.trim()) return -1;
  const lastSteer = steers.reduce(
    (max, steer) => Math.max(max, steer.beforePartOrdinal ?? Infinity),
    -Infinity,
  );
  return part.ordinal >= lastSteer ? index : -1;
}
