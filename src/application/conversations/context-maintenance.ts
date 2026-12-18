import type { ModelMessage } from 'ai';
import { isBudgetedContextTool } from '../../shared/knowledge-context-budget.ts';
import { isTeamDirectSession } from '../../shared/contracts/team-direct.ts';
import { isTeamLocalReadTool } from '../../shared/contracts/team-notice.ts';
import {
  EMPTY_TOOL_RESULT_MODEL_BUDGET,
  reduceToolResultModelView,
  toolResultPressurePrunable,
  type ToolResultModelBudget,
} from '../../shared/contracts/tools/model-view.ts';
import { compactionThreshold, estimateContextTokens } from '../../harness/core/context-usage.ts';
import type {
  MaintainContextInput,
  MaintainContextResult,
  RunContextUnit,
} from '../../harness/core/run-types.ts';
import type { ToolExecution } from '../../harness/ports/tool-store.ts';
import type { ConversationStore } from '../ports/conversation-store.ts';
import type { HistoryContext } from './chat-history.ts';
import { ContextNoBoundaryError, type ContextCompactionBudget } from './context-compaction.ts';
import { compactRunStepCheckpoint, type CompactionContext } from './history-compaction.ts';

export type MaintenanceHistoryContext = Pick<
  HistoryContext,
  'runId' | 'model' | 'signal' | 'reportContextCompaction'
> &
  Partial<
    Pick<
      HistoryContext,
      | 'observedTokens'
      | 'additionalTokens'
      | 'skillContextTokens'
      | 'preferences'
      | 'modelRef'
      | 'compactionBudget'
      | 'inputContent'
      | 'allowStepCompaction'
    >
  >;

export interface ContextMaintenanceDeps {
  store: ConversationStore;
  readHistory: (
    sessionId: string,
    inputMessageId: string,
    context: MaintenanceHistoryContext,
  ) => Promise<readonly ModelMessage[]>;
  modelRef: string;
  compactionBudget: ContextCompactionBudget;
}

const RUN_STEP_RETAIN_RATIO = 0.16;

function shiftUnits(
  units: readonly RunContextUnit[],
  from: number,
  delta: number,
): RunContextUnit[] {
  return units.slice(from).map((unit) => ({
    ...unit,
    start: unit.start + delta,
    end: unit.end + delta,
    tools: unit.tools.map((tool) => ({ ...tool, messageIndex: tool.messageIndex + delta })),
  }));
}

function withToolOutput(message: ModelMessage, callId: string, value: string): ModelMessage {
  if (message.role !== 'tool' || !Array.isArray(message.content)) return message;
  return {
    ...message,
    content: message.content.map((part) =>
      part.type === 'tool-result' && part.toolCallId === callId
        ? { ...part, output: { type: 'text' as const, value } }
        : part,
    ),
  };
}

function retainCountFor(
  units: readonly RunContextUnit[],
  messages: readonly ModelMessage[],
  retainTokens: number,
): number {
  if (!units.length) return 0;
  let count = 1;
  let retained = estimateContextTokens(messages.slice(units.at(-1)!.start, units.at(-1)!.end));
  for (let index = units.length - 2; index >= 0 && retained < retainTokens; index--) {
    retained += estimateContextTokens(messages.slice(units[index]!.start, units[index]!.end));
    count += 1;
  }
  return count;
}

/**
 * 模型步骤前的上下文压力维护：压力裁剪当前运行工具结果、重估、历史压缩、步骤级检查点。
 * 低于阈值时不做任何修改。原始记录不在本函数改写。
 */
export async function maintainRunContext(
  deps: ContextMaintenanceDeps,
  input: MaintainContextInput,
): Promise<MaintainContextResult | undefined> {
  const window = input.model.contextWindow;
  if (!window) return undefined;
  const reserve = input.model.contextOutputReserve ?? input.model.maxOutputTokens ?? 0;
  const threshold = compactionThreshold(
    window,
    input.preferences?.contextCompactThresholdPercent ?? 80,
    reserve,
  );
  const hardLimit = window * 0.9 - reserve;
  const observedBase =
    input.observedTokens === undefined
      ? undefined
      : Math.max(0, input.observedTokens - input.observedSkillTokens);
  let currentObserved = observedBase;
  let messages = [...input.messages];
  let historyLength = input.historyLength;
  let units = input.units.map((unit) => ({
    ...unit,
    tools: unit.tools.map((tool) => ({ ...tool })),
  }));
  let modelBudget: ToolResultModelBudget = input.modelBudget;

  const estimate = () => estimateContextTokens(messages);
  const usage = () => Math.max(currentObserved ?? 0, estimate());
  const overThreshold = () => usage() + input.skillContextTokens >= threshold;
  const adjustObserved = (before: number, after: number) => {
    if (currentObserved !== undefined)
      currentObserved = Math.max(0, currentObserved - Math.max(0, before - after));
  };
  const finish = (): MaintainContextResult => ({
    messages,
    historyLength,
    units,
    ...(currentObserved === undefined
      ? {}
      : { observedTokens: currentObserved + input.observedSkillTokens }),
    modelBudget,
  });

  if (!overThreshold()) return undefined;

  const store = deps.store;
  const prunedSet = new Set(
    store.listToolResultPrunes ? await store.listToolResultPrunes(input.sessionId) : [],
  );
  const executionIds = new Set<string>();
  for (const unit of units) for (const tool of unit.tools) executionIds.add(tool.executionId);
  const executions = new Map<string, ToolExecution | null>();
  await Promise.all(
    [...executionIds].map(async (executionId) => {
      executions.set(executionId, await store.getToolExecution(executionId));
    }),
  );
  const teamDirect = isTeamDirectSession(input.sessionId);
  const isTeamReceipt = (record: ToolExecution) =>
    teamDirect &&
    record.result !== null &&
    (record.result.type === 'skill' || isTeamLocalReadTool(record.name));

  // 1. 压力裁剪：只看单结果正常模型视图是否超过阈值，不看每运行累计预算。
  const candidates = new Set<string>();
  for (const executionId of executionIds) {
    const record = executions.get(executionId);
    if (!record || record.status !== 'succeeded' || !record.result) continue;
    if (prunedSet.has(executionId) || isTeamReceipt(record)) continue;
    if (
      toolResultPressurePrunable({
        toolName: record.name,
        rawResult: record.result,
        executionId: record.executionId,
      })
    )
      candidates.add(executionId);
  }
  if (candidates.size && store.markToolResultsPruned) {
    await store.markToolResultsPruned({
      sessionId: input.sessionId,
      executionIds: [...candidates],
    });
    for (const executionId of candidates) prunedSet.add(executionId);
    const before = estimate();
    let budget: ToolResultModelBudget = EMPTY_TOOL_RESULT_MODEL_BUDGET;
    for (const unit of units) {
      for (const tool of unit.tools) {
        const record = executions.get(tool.executionId);
        if (!record || record.status !== 'succeeded' || !record.result) continue;
        const step = reduceToolResultModelView({
          toolName: record.name,
          rawResult: record.result,
          executionId: record.executionId,
          budget,
          pruned: prunedSet.has(record.executionId),
        });
        budget = step.budget;
        if (isTeamReceipt(record) || isBudgetedContextTool(record.name)) continue;
        const message = messages[tool.messageIndex];
        if (!message) continue;
        messages[tool.messageIndex] = withToolOutput(message, tool.callId, step.output);
      }
    }
    modelBudget = budget;
    adjustObserved(before, estimate());
  }
  if (!overThreshold()) return finish();

  // 2. 历史压缩（含历史工具结果的压力裁剪）；仍超限时再处理当前运行步骤。
  const beforeHistory = estimate();
  const nextHistory = await deps.readHistory(input.sessionId, input.inputMessageId, {
    runId: input.runId,
    model: input.model,
    signal: input.signal,
    reportContextCompaction: input.reportContextCompaction,
    ...(currentObserved === undefined ? {} : { observedTokens: currentObserved }),
    additionalTokens: estimateContextTokens(messages.slice(historyLength)),
    ...(input.skillContextTokens ? { skillContextTokens: input.skillContextTokens } : {}),
    ...(input.preferences ? { preferences: input.preferences } : {}),
    inputContent: input.inputContent,
    modelRef: deps.modelRef,
    compactionBudget: deps.compactionBudget,
    allowStepCompaction: true,
  });
  const previousHistoryLength = historyLength;
  messages.splice(0, previousHistoryLength, ...nextHistory);
  historyLength = nextHistory.length;
  if (historyLength !== previousHistoryLength)
    units = shiftUnits(units, 0, historyLength - previousHistoryLength);
  adjustObserved(beforeHistory, estimate());
  if (!overThreshold()) return finish();

  // 3. 步骤级检查点：保留近期尾部，压缩更早的已结束步骤。
  const compactionContext: CompactionContext = {
    runId: input.runId,
    model: input.model,
    signal: input.signal,
    reportContextCompaction: input.reportContextCompaction,
    ...(input.preferences ? { preferences: input.preferences } : {}),
    modelRef: deps.modelRef,
    compactionBudget: deps.compactionBudget,
  };
  const retainTokens = Math.floor(Math.max(0, window - reserve) * RUN_STEP_RETAIN_RATIO);
  const retainCount = retainCountFor(units, messages, retainTokens);
  const compactableCount = units.length - retainCount;
  let compactedPrefix = false;
  if (compactableCount > 0) {
    const prefixStart = historyLength + 1;
    // 只压缩到最后一个被压缩步骤的结尾；其后的无工具续写步骤保留在检查点之后，
    // 与历史回放按分块序号跳过前缀的顺序一致。
    const prefixEnd = units[compactableCount - 1]!.end;
    if (prefixEnd > prefixStart) {
      const previous = store.getRunStepCheckpoint
        ? await store.getRunStepCheckpoint({ runId: input.runId, sessionId: input.sessionId })
        : null;
      const expectedThroughPartOrdinal = previous?.throughPartOrdinal ?? -1;
      const throughPartOrdinal = units[compactableCount - 1]!.throughPartOrdinal;
      const beforeCheckpoint = estimate();
      const result = await compactRunStepCheckpoint(store, compactionContext, input.sessionId, {
        throughPartOrdinal,
        expectedThroughPartOrdinal,
        history: messages.slice(prefixStart, prefixEnd),
      });
      messages = [
        ...messages.slice(0, historyLength + 1),
        result.message,
        ...messages.slice(prefixEnd),
      ];
      const delta = historyLength + 2 - prefixEnd;
      units = shiftUnits(units, compactableCount, delta);
      adjustObserved(beforeCheckpoint, estimate());
      compactedPrefix = true;
    }
  }
  if (compactedPrefix) {
    // 被压缩前缀的工具结果已不再发送，按保留尾部重新累计每运行预算，保持与历史回放一致。
    const beforeRecompute = estimate();
    let budget: ToolResultModelBudget = EMPTY_TOOL_RESULT_MODEL_BUDGET;
    for (const unit of units) {
      for (const tool of unit.tools) {
        const record = executions.get(tool.executionId);
        if (!record || record.status !== 'succeeded' || !record.result) continue;
        const step = reduceToolResultModelView({
          toolName: record.name,
          rawResult: record.result,
          executionId: record.executionId,
          budget,
          pruned: prunedSet.has(record.executionId),
        });
        budget = step.budget;
        if (isTeamReceipt(record) || isBudgetedContextTool(record.name)) continue;
        const message = messages[tool.messageIndex];
        if (!message) continue;
        messages[tool.messageIndex] = withToolOutput(message, tool.callId, step.output);
      }
    }
    modelBudget = budget;
    adjustObserved(beforeRecompute, estimate());
  }
  if (usage() >= hardLimit) throw new ContextNoBoundaryError();
  return finish();
}
