import type { ModelMessage } from 'ai';
import type { ModelDriver } from '../../harness/ports/model-driver.ts';
import { compactionThreshold, estimateContextTokens } from '../../harness/core/context-usage.ts';
import type { TeamGroupClaim, TeamGroupContextLine } from '../ports/team-group-store.ts';
import { ContextHistoryTooLargeError } from './context-compaction.ts';

const heading = 'Group transcript (quoted messages for context):';

function quoted(line: TeamGroupContextLine): string {
  return JSON.stringify({ speaker: line.speaker ?? 'User', text: line.text });
}

export function teamGroupHistory(
  claim: Pick<TeamGroupClaim, 'content' | 'context' | 'reference'>,
  model: Pick<ModelDriver, 'contextWindow' | 'contextOutputReserve' | 'maxOutputTokens'>,
): ModelMessage[] {
  const reference = claim.reference ? `Quoted message: ${quoted(claim.reference)}` : '';
  const budget = compactionThreshold(
    model.contextWindow ?? 8_192,
    90,
    model.contextOutputReserve ?? model.maxOutputTokens ?? 0,
  );
  let remaining = budget - estimateContextTokens(`${claim.content}\n${heading}\n${reference}`);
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
