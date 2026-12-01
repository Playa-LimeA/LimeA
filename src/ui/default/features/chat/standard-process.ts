import type { ChatMessage, ChatMessagePart } from '../../../../shared/contracts/chat.ts';
import type { DeliveredSteer } from '../../../../shared/contracts/session-inputs.ts';
import { findFinalAnswerIndex } from '../../../../shared/final-chat-answer.ts';
import { nativeSearchKey, readNativeSearchPart } from './native-search-parts.ts';

interface StandardProcessActivity {
  kind: 'activity';
  key: string;
  parts: ChatMessagePart[];
  closed: boolean;
}

export type StandardProcessNode =
  | { kind: 'part'; part: ChatMessagePart }
  | { kind: 'steer'; steer: DeliveredSteer }
  | StandardProcessActivity;

function isVisibleText(part: ChatMessagePart): boolean {
  return part.kind === 'text' && !part.recoveryExcluded && Boolean(part.text.trim());
}

/** 按持久分块投影展示，迟到的工具结果仍属于原活动组。 */
export function groupStandardProcess(
  parts: readonly ChatMessagePart[],
  steers: readonly DeliveredSteer[],
  roundEnded: boolean,
): StandardProcessNode[] {
  const nodes: StandardProcessNode[] = [];
  const searches = new Map<string, StandardProcessActivity>();
  let active: StandardProcessActivity | undefined;
  let nextSteer = 0;

  const closeActivity = () => {
    if (active) active.closed = true;
    active = undefined;
  };
  const addActivityPart = (part: ChatMessagePart): StandardProcessActivity => {
    if (!active) {
      active = { kind: 'activity', key: part.partId, parts: [], closed: false };
      nodes.push(active);
    }
    active.parts.push(part);
    return active;
  };
  const addSteer = (steer: DeliveredSteer) => {
    closeActivity();
    nodes.push({ kind: 'steer', steer });
  };

  for (const part of parts) {
    while (
      nextSteer < steers.length &&
      (steers[nextSteer]!.beforePartOrdinal ?? Infinity) <= part.ordinal
    )
      addSteer(steers[nextSteer++]!);

    if (part.kind === 'tool') {
      addActivityPart(part);
      continue;
    }
    const search = readNativeSearchPart(part);
    if (search?.observation.type === 'source') continue;
    if (search?.observation.type === 'activity') {
      const key = nativeSearchKey(search);
      const owner = searches.get(key);
      if (search.observation.state === 'started') {
        if (!owner) searches.set(key, addActivityPart(part));
        continue;
      }
      if (owner) {
        owner.parts.push(part);
        continue;
      }
    }
    if (part.kind === 'text') {
      if (isVisibleText(part)) closeActivity();
      else if (part.state !== 'truncated') continue;
    }
    if (active && part.kind === 'reasoning') active.parts.push(part);
    else nodes.push({ kind: 'part', part });
  }
  while (nextSteer < steers.length) addSteer(steers[nextSteer++]!);
  if (roundEnded) closeActivity();
  return nodes;
}

function afterActivity(
  text: readonly ChatMessagePart[],
  boundary: ChatMessagePart | undefined,
): readonly ChatMessagePart[] {
  if (!boundary) return text;
  // 一个文字块可能在搜索开始时仍在流式生成，保留整个分块。
  const suffix = text.filter(
    (part) => part.ordinal > boundary.ordinal || (part.endedAt ?? 0) > boundary.startedAt,
  );
  return suffix.length ? suffix : text;
}

function finalAttemptActivity(
  parts: readonly ChatMessagePart[],
  stepId: string,
  attemptId: string,
): ChatMessagePart | undefined {
  const startedSearches = new Set<string>();
  let lastActivity: ChatMessagePart | undefined;
  for (const part of parts) {
    if (part.kind === 'tool' && part.tool?.stepId === stepId) {
      lastActivity = part;
      continue;
    }
    const search = readNativeSearchPart(part);
    if (
      search?.observation.type !== 'activity' ||
      search.observation.state !== 'started' ||
      search.stepId !== stepId ||
      search.attemptId !== attemptId ||
      startedSearches.has(search.observation.id)
    )
      continue;
    startedSearches.add(search.observation.id);
    lastActivity = part;
  }
  return lastActivity;
}

/** 仅在整轮完成后确定答复。归属不足时保留尚不能证明是过程的文字。 */
export function getStandardAnswerParts(message: ChatMessage): readonly ChatMessagePart[] {
  if (message.status !== 'complete') return [];
  const lastSteer = (message.steers ?? []).reduce(
    (last, steer) => Math.max(last, steer.beforePartOrdinal ?? Infinity),
    -Infinity,
  );
  const text = message.parts.filter((part) => part.ordinal >= lastSteer && isVisibleText(part));
  const request = message.modelRequest;
  if (request?.state === 'completed' && request.runId === message.runId) {
    const attemptText = text.filter((part) => part.attemptId === request.attemptId);
    if (attemptText.length) {
      const boundary = finalAttemptActivity(message.parts, request.stepId, request.attemptId);
      // 分支和历史快照可能带有归属缺失的分块，保留最终请求范围内的这些文字。
      const firstAttemptOrdinal = attemptText[0]!.ordinal;
      const candidates = text.filter(
        (part) =>
          part.attemptId === request.attemptId ||
          (!part.attemptId && part.ordinal >= firstAttemptOrdinal),
      );
      return afterActivity(candidates, boundary);
    }
  }

  const answer = message.parts[findFinalAnswerIndex(message.parts, message.steers)];
  if (!answer || answer.recoveryExcluded) return text;
  // 缺少尝试身份的旧消息只以本地工具划界。原生搜索可能和最终正文属于同一步。
  const boundary = message.parts.findLast(
    (part) => part.kind === 'tool' && part.ordinal < answer.ordinal,
  );
  return afterActivity(text, boundary);
}
