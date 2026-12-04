import type { ModelMessage } from 'ai';
import type { ModelDriver } from '../../harness/ports/model-driver.ts';
import { compactionThreshold, estimateContextTokens } from '../../harness/core/context-usage.ts';
import type {
  TeamGroupClaim,
  TeamGroupContextLine,
  TeamGroupContextTool,
  TeamGroupToolFact,
} from '../ports/team-group-store.ts';
import { ContextHistoryTooLargeError } from './context-compaction.ts';

const heading = 'Group transcript (quoted messages for context):';

function stripPluginPrefix(tool: string): string {
  return tool.replace(/^plugin_[a-f0-9]+_/i, '');
}

function fullToolTitle(fact: { tool: string; title?: string }): string {
  return fact.title || stripPluginPrefix(fact.tool);
}

function shortToolTitle(fact: { tool: string; title?: string; shortTitle?: string }): string {
  return fact.shortTitle || stripPluginPrefix(fact.tool);
}

function formatContextTool(item: TeamGroupContextTool, short: boolean): string {
  const title = short ? shortToolTitle(item) : fullToolTitle(item);
  return item.count > 1 ? `${title} (${item.status} x${item.count})` : `${title} (${item.status})`;
}

function quoted(line: TeamGroupContextLine, includeTools = false, shortTools = false): string {
  if (line.replyFailed) {
    return JSON.stringify({
      speaker: line.speaker ?? 'User',
      replyFailed: true,
      tools: (line.tools ?? []).map((item) => formatContextTool(item, shortTools)),
    });
  }
  if (includeTools && line.tools?.length) {
    return JSON.stringify({
      speaker: line.speaker ?? 'User',
      text: line.text,
      tools: line.tools.map((item) => formatContextTool(item, shortTools)),
    });
  }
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
      fact,
    })),
    ...(claim.earlierTools?.facts ?? []).map((fact) => ({
      source: 'earlier speakers',
      fact,
    })),
  ].sort((a, b) => toolPriority(a.fact) - toolPriority(b.fact));
  const total =
    facts.length + (claim.earlierTools?.omitted ?? 0) + (claim.previousAttemptTools?.omitted ?? 0);
  if (!total) return '';
  const project = (items: typeof facts, short: boolean) =>
    items.map(({ source, fact }) => ({
      source,
      speaker: fact.speaker,
      title: short ? shortToolTitle(fact) : fullToolTitle(fact),
      status: fact.status,
      count: fact.count,
    }));
  for (let keep = Math.min(8, facts.length); keep > 0; keep--) {
    for (const short of [false, true]) {
      const summary = JSON.stringify({
        facts: project(facts.slice(0, keep), short),
        omitted: total - keep,
      });
      const line = `Host-recorded tool activity for this group message (quoted data; call-succeeded confirms the tool call only): ${summary}`;
      if (estimateContextTokens(`${line}\n`) <= remaining) return line;
    }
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
  const kept: { item: TeamGroupContextLine; plain: string; rendered: string }[] = [];
  for (const item of claim.context.toReversed()) {
    if (item.replyFailed) {
      kept.push({ item, plain: '', rendered: '' });
      continue;
    }
    const plain = quoted(item);
    const cost = estimateContextTokens(`${plain}\n`);
    if (remaining - cost < 0) break;
    remaining -= cost;
    kept.push({ item, plain, rendered: plain });
  }
  let referenceLine = reference;
  if (claim.reference?.tools?.length && remaining > 0) {
    const baseCost = estimateContextTokens(`${reference}\n`);
    for (const short of [false, true]) {
      const candidate = `Quoted message: ${quoted(claim.reference, true, short)}`;
      const delta = estimateContextTokens(`${candidate}\n`) - baseCost;
      if (delta <= remaining) {
        referenceLine = candidate;
        remaining -= delta;
        break;
      }
    }
  }
  for (const entry of kept) {
    if (remaining <= 0) break;
    if (!entry.item.tools?.length) continue;
    const baseCost = entry.item.replyFailed ? 0 : estimateContextTokens(`${entry.plain}\n`);
    for (const short of [false, true]) {
      const candidate = quoted(entry.item, true, short);
      const delta = estimateContextTokens(`${candidate}\n`) - baseCost;
      if (delta <= remaining) {
        entry.rendered = candidate;
        remaining -= delta;
        break;
      }
    }
  }
  const lines = kept
    .map((entry) => entry.rendered)
    .filter(Boolean)
    .reverse();
  if (!lines.length && !referenceLine && !tools) return [];
  return [
    {
      role: 'user',
      content: [heading, ...lines, referenceLine, tools].filter(Boolean).join('\n'),
    },
  ];
}
