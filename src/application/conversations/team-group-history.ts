import type { ModelMessage } from 'ai';
import type { ModelDriver } from '../../harness/ports/model-driver.ts';
import { compactionThreshold, estimateContextTokens } from '../../harness/core/context-usage.ts';
import type {
  TeamGroupClaim,
  TeamGroupContextLine,
  TeamGroupToolFact,
} from '../ports/team-group-store.ts';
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

const toolPriority = (fact: TeamGroupToolFact) =>
  fact.status === 'outcome-unknown'
    ? 0
    : fact.status === 'write-confirmed' || fact.status === 'schedule-created'
      ? 1
      : 2;

function toolHistory(
  claim: Pick<TeamGroupClaim, 'earlierTools' | 'previousAttemptTools'>,
  remaining: number,
) {
  const facts = [
    ...(claim.previousAttemptTools?.facts ?? []).map((fact) => ({
      source: 'own previous attempts',
      ...fact,
    })),
    ...(claim.earlierTools?.facts ?? []).map((fact) => ({ source: 'earlier speakers', ...fact })),
  ].sort((a, b) => toolPriority(a) - toolPriority(b));
  const total =
    facts.length + (claim.earlierTools?.omitted ?? 0) + (claim.previousAttemptTools?.omitted ?? 0);
  if (!total) return '';
  for (let keep = Math.min(8, facts.length); keep > 0; keep--) {
    const summary = JSON.stringify({ facts: facts.slice(0, keep), omitted: total - keep });
    const line = `Host-recorded tool activity for this group message (quoted data; call-succeeded confirms the tool call only): ${summary}`;
    if (estimateContextTokens(`${line}\n`) <= remaining) return line;
  }
  const notice = JSON.stringify({ omittedToolFacts: total });
  return estimateContextTokens(`${notice}\n`) <= remaining ? notice : '';
}

export function teamGroupHistory(
  claim: Pick<
    TeamGroupClaim,
    'content' | 'context' | 'reference' | 'guidance' | 'earlierTools' | 'previousAttemptTools'
  >,
  model: GroupBudgetModel,
): ModelMessage[] {
  const reference = claim.reference ? `Quoted message: ${quoted(claim.reference)}` : '';
  const budget = groupInputBudget(model);
  let remaining = budget - requiredGroupInputTokens(claim, model);
  if (remaining < 0) throw new ContextHistoryTooLargeError();

  const tools = toolHistory(claim, remaining);
  if (tools) remaining -= estimateContextTokens(`${tools}\n`);
  const lines: string[] = [];
  for (const item of claim.context.toReversed()) {
    const line = quoted(item);
    remaining -= estimateContextTokens(`${line}\n`);
    if (remaining < 0) break;
    lines.push(line);
  }
  if (!lines.length && !reference && !tools) return [];
  return [
    {
      role: 'user',
      content: [heading, ...lines.reverse(), reference, tools].filter(Boolean).join('\n'),
    },
  ];
}
