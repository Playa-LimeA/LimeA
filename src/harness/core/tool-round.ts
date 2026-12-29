import type { ModelMessage } from 'ai';
import type { ModelPreferences } from '../../shared/contracts/model-preferences.ts';
import {
  remainingKnowledgeBudgetBytes,
  isBudgetedContextTool,
} from '../../shared/knowledge-context-budget.ts';
import { knowledgeErrorReference } from '../../shared/contracts/tools/knowledge.ts';
import {
  EMPTY_TOOL_RESULT_MODEL_BUDGET,
  reduceToolResultModelView,
  type ToolResultModelBudget,
} from '../../shared/contracts/tools/model-view.ts';
import type { ToolExecution } from '../ports/tool-store.ts';
import type { RunRecord } from '../ports/run-store.ts';
import { dispatchTool } from '../tools/dispatcher.ts';
import { createPrivateModel } from './private-model.ts';
import type { RunOutput } from './run-output.ts';
import type { ModelStepResult } from './model-step.ts';
import type { RunTools, RunTrace, StartRun } from './run-types.ts';

/** Executes an accepted tool round without deciding whole-run success. */
export async function executeToolRound(args: {
  input: Pick<StartRun, 'model' | 'workspaceRoot' | 'conversationMode'>;
  record: RunRecord;
  stepId: string;
  stepTools: RunTools;
  step: ModelStepResult;
  initialTool: string | undefined;
  preferences: ModelPreferences | undefined;
  controller: Pick<AbortController, 'signal'>;
  output: RunOutput;
  trace: RunTrace;
  modelBudget?: ToolResultModelBudget;
}) {
  const { input, record, stepId, stepTools, preferences, controller, output, trace } = args;
  let modelBudget = args.modelBudget ?? EMPTY_TOOL_RESULT_MODEL_BUDGET;
  const { calls, responseMessages, stepStart, modelMessages, knowledgeBudget, observedTokens } =
    args.step;
  const parts = output.parts;
  let { initialTool } = args;
  let unknown = false;
  const responseForContext: ModelMessage[] = responseMessages ?? [
    {
      role: 'assistant',
      content: [
        ...parts
          .slice(stepStart)
          .filter((part) => part.kind === 'text')
          .map((part) => ({ type: 'text' as const, text: part.text })),
        ...[...calls.values()].map((entry) => ({
          type: 'tool-call' as const,
          toolCallId: entry.record.callId,
          toolName: entry.record.name,
          input: entry.input,
        })),
      ],
    },
  ];
  const results: ModelMessage[] = [];
  const resultRefs: Array<{
    index: number;
    executionId: string;
    toolName: string;
    callId: string;
  }> = [];
  const mixedRequest =
    calls.size > 1 && [...calls.values()].some((e) => e.record.name === 'ComputerControl');
  for (const entry of calls.values()) {
    if (controller.signal.aborted) break;
    // Earlier calls in this same response may have opened an interaction or advanced it.
    // Recheck before queuing side effects; an interactive move requires a fresh model step.
    const currentInteraction = await stepTools.interactionPolicy?.(record);
    const outOfTurn = Boolean(
      currentInteraction &&
      (results.length > 0 || !currentInteraction.toolNames.includes(entry.record.name)),
    );
    trace('run.tool-dispatch', { executionId: entry.record.executionId, stepId });
    const definition = stepTools.definitions.find((value) => value.name === entry.record.name)!;
    const updated = await dispatchTool({
      record: entry.record,
      input: entry.input,
      invalid:
        mixedRequest ||
        entry.invalid ||
        outOfTurn ||
        (entry.record.name === 'WaitAgents' && calls.size > 1),
      definition,
      context: {
        ...(isBudgetedContextTool(entry.record.name)
          ? {
              knowledgeBudgetBytes: remainingKnowledgeBudgetBytes({
                ...knowledgeBudget,
                observedTokens,
                messages: [...modelMessages, ...responseForContext, ...results],
              }),
            }
          : {}),
        privateModel: createPrivateModel(input.model, controller.signal, preferences?.timeoutMs),
        conversationMode: record.conversationMode ?? input.conversationMode ?? 'work',
        sessionId: record.sessionId,
        workspaceId: record.workspaceId ?? null,
        permissionMode: record.permissionMode ?? 'request',
        messageId: record.outputMessageId,
        stepId,
        ...(record.shellSnapshot ? { shellSnapshot: record.shellSnapshot } : {}),
      },
      store: stepTools.store,
      readToolEffectStatus: stepTools.readToolEffectStatus,
      readConnectionWriteStatus: stepTools.readConnectionWriteStatus,
      workspaceRoot: input.workspaceRoot ?? '',
      signal: controller.signal,
      ...(stepTools?.acquireWrite
        ? {
            acquireWrite: () => stepTools.acquireWrite!(record, entry.record, controller.signal),
          }
        : {}),
      ...(stepTools?.authorize
        ? {
            authorize: (
              execution: ToolExecution,
              signal: AbortSignal,
              onPending: () => Promise<void>,
            ) => stepTools.authorize!(record, execution, signal, onPending, definition),
          }
        : {}),
      publish(value) {
        trace('run.tool-state', {
          executionId: value.executionId,
          status: value.status,
          errorCode: value.errorCode,
          ...(value.errorMessage ? { errorMessage: value.errorMessage } : {}),
        });
        output.updateTool(entry.part, value);
        entry.record = value;
      },
    });
    if (
      updated.status === 'succeeded' &&
      updated.name === 'Skill' &&
      updated.result?.type === 'skill' &&
      !controller.signal.aborted
    )
      await stepTools.skillToolCommitted?.(record, updated.result, controller.signal);
    if (updated.status === 'succeeded' && updated.name === initialTool) initialTool = undefined;
    // A write with an unconfirmed outcome must not be replayed by this response
    // or by a subsequent model step. The persisted execution remains authoritative.
    if (updated.status === 'unknown') {
      unknown = true;
      break;
    }
    const pausedHelper =
      updated.status === 'cancelled' &&
      !controller.signal.aborted &&
      (updated.name === 'Ask' || updated.name === 'Todo') &&
      stepTools.definitions.some((t) => t.name === 'ComputerRead');
    if ((updated.status === 'cancelled' && !pausedHelper) || updated.status === 'queued') break;
    if (updated.result) {
      const step = reduceToolResultModelView({
        toolName: updated.name,
        rawResult: updated.result,
        executionId: updated.executionId,
        budget: modelBudget,
      });
      modelBudget = step.budget;
      resultRefs.push({
        index: results.length,
        executionId: updated.executionId,
        toolName: updated.name,
        callId: updated.callId,
      });
      results.push({
        role: 'tool',
        content: [
          {
            type: 'tool-result',
            toolCallId: updated.callId,
            toolName: updated.name,
            output: { type: 'text', value: step.output },
          },
        ],
      });
      continue;
    }
    resultRefs.push({
      index: results.length,
      executionId: updated.executionId,
      toolName: updated.name,
      callId: updated.callId,
    });
    results.push({
      role: 'tool',
      content: [
        {
          type: 'tool-result',
          toolCallId: updated.callId,
          toolName: updated.name,
          output: {
            type: 'error-text',
            value: pausedHelper
              ? 'computer-paused: previous request cancelled, observe again'
              : knowledgeErrorReference(
                  updated.name,
                  updated.errorMessage
                    ? `${updated.errorCode}: ${updated.errorMessage}`
                    : (updated.errorCode ?? 'read-io-failed'),
                  updated.executionId,
                ),
          },
        },
      ],
    });
  }

  return { initialTool, unknown, results, resultRefs, responseForContext, modelBudget };
}
