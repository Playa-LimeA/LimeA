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

export type GroupBudgetModel = Pick<
  ModelDriver,
  'contextWindow' | 'contextOutputReserve' | 'maxOutputTokens' | 'groupPromptTokens'
>;

function groupInputBudget(model: GroupBudgetModel): number {
  return (
    compactionThreshold(
      model.contextWindow ?? 8_192,
      90,
      model.contextOutputReserve ?? model.maxOutputTokens ?? 0,
    ) - (model.groupPromptTokens ?? 0)
  );
}

function formatGroupGuidance(content: string, items: readonly string[], omittedCount = 0): string {
  if (!items.length && omittedCount === 0) return content;
  const lines = omittedCount > 0 ? [`已省略 ${omittedCount} 条较早引导`, ...items] : items;
  return `${content}\n\n本轮进行中用户追加的引导：\n${lines.join('\n')}`;
}

export function teamGroupModelContent(claim: RequiredGroupInput, model?: GroupBudgetModel): string {
  const guidance = claim.guidance?.filter((text) => text.length > 0) ?? [];
  if (!guidance.length) return claim.content;
  const full = formatGroupGuidance(claim.content, guidance);
  if (!model) return full;

  const reference = claim.reference ? `Quoted message: ${quoted(claim.reference)}` : '';
  const available = groupInputBudget(model);
  const fits = (candidate: string) =>
    estimateContextTokens(`${candidate}\n${heading}\n${reference}`) <= available;

  if (fits(full)) return full;
  if (!fits(claim.content)) return claim.content;

  for (let keep = guidance.length - 1; keep >= 1; keep--) {
    const candidate = formatGroupGuidance(
      claim.content,
      guidance.slice(guidance.length - keep),
      guidance.length - keep,
    );
    if (fits(candidate)) return candidate;
  }

  const noticeOnly = formatGroupGuidance(claim.content, [], guidance.length);
  return fits(noticeOnly) ? noticeOnly : claim.content;
}

export function requiredGroupInputTokens(claim: RequiredGroupInput, model?: GroupBudgetModel) {
  const reference = claim.reference ? `Quoted message: ${quoted(claim.reference)}` : '';
  return estimateContextTokens(`${teamGroupModelContent(claim, model)}\n${heading}\n${reference}`);
}

export interface GroupSchedulePromptContext {
  members: NonNullable<TeamGroupClaim['scheduleMembers']>;
  anchorAt: number;
  requiredTokens: number;
}

export function teamGroupHistory(
  claim: Pick<TeamGroupClaim, 'content' | 'context' | 'reference' | 'guidance'>,
  model: GroupBudgetModel,
): ModelMessage[] {
  const reference = claim.reference ? `Quoted message: ${quoted(claim.reference)}` : '';
  const budget = groupInputBudget(model);
  let remaining = budget - requiredGroupInputTokens(claim, model);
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
