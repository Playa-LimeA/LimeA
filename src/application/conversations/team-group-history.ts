import type { ModelMessage } from 'ai';
import type { ModelDriver } from '../../harness/ports/model-driver.ts';
import { compactionThreshold, estimateContextTokens } from '../../harness/core/context-usage.ts';
import type { TeamGroupClaim, TeamGroupContextLine } from '../ports/team-group-store.ts';
import { ContextHistoryTooLargeError } from './context-compaction.ts';

const heading = 'Group transcript (quoted messages for context):';

function quoted(line: TeamGroupContextLine): string {
  return JSON.stringify({ speaker: line.speaker ?? 'User', text: line.text });
}

type RequiredGroupInput = Pick<TeamGroupClaim, 'content' | 'reference' | 'guidance'>;

export function teamGroupModelContent(claim: Pick<TeamGroupClaim, 'content' | 'guidance'>): string {
  const guidance = claim.guidance?.filter((text) => text.length > 0) ?? [];
  if (!guidance.length) return claim.content;
  return `${claim.content}\n\n本轮进行中用户追加的引导：\n${guidance.join('\n')}`;
}

export function requiredGroupInputTokens(claim: RequiredGroupInput) {
  const reference = claim.reference ? `Quoted message: ${quoted(claim.reference)}` : '';
  return estimateContextTokens(`${teamGroupModelContent(claim)}\n${heading}\n${reference}`);
}

export interface GroupSchedulePromptContext {
  members: NonNullable<TeamGroupClaim['scheduleMembers']>;
  anchorAt: number;
  requiredTokens: number;
}

export function teamGroupHistory(
  claim: Pick<TeamGroupClaim, 'content' | 'context' | 'reference' | 'guidance'>,
  model: Pick<
    ModelDriver,
    'contextWindow' | 'contextOutputReserve' | 'maxOutputTokens' | 'groupPromptTokens'
  >,
): ModelMessage[] {
  const reference = claim.reference ? `Quoted message: ${quoted(claim.reference)}` : '';
  const budget = compactionThreshold(
    model.contextWindow ?? 8_192,
    90,
    model.contextOutputReserve ?? model.maxOutputTokens ?? 0,
  );
  let remaining = budget - requiredGroupInputTokens(claim) - (model.groupPromptTokens ?? 0);
  if (remaining < 0) throw new ContextHistoryTooLargeError();

  const lines: string[] = [];
  for (const item of claim.context.toReversed()) {
    const line = quoted(item);
    remaining -= estimateContextTokens(`${line}\n`);
    if (remaining < 0) break;
    lines.push(line);
  }
  if (!lines.length && !reference) return [];
  return [
    { role: 'user', content: [heading, ...lines.reverse(), reference].filter(Boolean).join('\n') },
  ];
}
