import { isTeamDirectSession } from '../../shared/contracts/team-direct.ts';
import { FileReadError } from '../ports/file-reader.ts';
import { randomUUID } from 'node:crypto';
import { asSchema } from '@ai-sdk/provider-utils';
import type { ModelMessage } from 'ai';
import {
  knowledgeMessageBytes,
  knowledgeContextFailure,
  isBudgetedContextTool,
} from '../../shared/knowledge-context-budget.ts';
import {
  MODEL_IMAGE_STEP_TIMEOUT_MS,
  MODEL_STEP_TIMEOUT_MS,
} from '../../shared/contracts/model-attempts.ts';
import { MAX_MESSAGE_PARTS } from '../../shared/contracts/message-limits.ts';
import type { ToolName } from '../../shared/contracts/tools/tool.ts';
import type { ModelDriver, SkillPreloadPlan } from '../ports/model-driver.ts';
import type { RunRecord } from '../ports/run-store.ts';
import type { RunEvent } from '../ports/run-events.ts';
import type { ToolExecution } from '../ports/tool-store.ts';
import type { ModelPreferences } from '../../shared/contracts/model-preferences.ts';
import { confirmToolWrite } from '../tools/dispatcher.ts';
import { createModelAttemptLifecycle } from './model-attempt-lifecycle.ts';
import { modelCompletionFailure } from './model-completion.ts';
import { estimateContextTokens } from './context-usage.ts';
import type { RunOutput, OutputPart } from './run-output.ts';
import type { RunOutputPersistence } from './run-output-persistence.ts';
import { failedOutcome, RunBoundaryError, type ExecutionOutcome } from './run-outcome.ts';
import type { RunControllerOptions, RunTools, RunTrace } from './run-types.ts';

export interface PendingToolCall {
  part: OutputPart;
  record: ToolExecution;
  input: unknown;
  invalid: boolean;
  ready: boolean;
}
export interface ModelStepResult {
  outcome: ExecutionOutcome;
  calls: ReadonlyMap<string, PendingToolCall>;
  responseMessages: ModelMessage[] | undefined;
  observedTokens: number | undefined;
  skillPreloadTokens: number;
  knowledgeBudget: {
    contextWindow: number | undefined;
    outputReserve: number | undefined;
    observedTokens: number | undefined;
    toolTokens: number;
    instructionTokens: number;
  };
  modelMessages: readonly ModelMessage[];
  stepStart: number;
  callCount: number;
}

/** 当前输入的内存标记，可随图片或工具投影的消息浅拷贝保留。 */
export const projectInstructionsUserMessage = Symbol('projectInstructionsUserMessage');

/** Consumes one response; its completion is not the whole run's completion. */
export async function executeModelStep(args: {
  input: { model: ModelDriver; workspaceRoot?: string | undefined };
  record: RunRecord;
  stepId: string;
  stepOrdinal: number;
  stepTools: RunTools | undefined;
  options: Pick<
    RunControllerOptions,
    'attempts' | 'retryPolicy' | 'prepareModelContext' | 'onModelContextPrepared'
  > & {
    tools?: Pick<RunTools, 'prepareModelMessages' | 'modelAttempt'> | undefined;
  };
  messages: readonly ModelMessage[];
  humanPrompt?: string;
  skillPreload?: SkillPreloadPlan;
  projectInstructions?: string;
  modelContext: () => Promise<readonly ModelMessage[]>;
  /** 本步输入固定后、发起请求前提交请求意图；失败时不发出请求。 */
  beforeRequest?: (() => Promise<void>) | undefined;
  interaction: Awaited<ReturnType<NonNullable<RunTools['interactionPolicy']>>>;
  consecutiveMissingToolCalls: number;
  observedTokens: number | undefined;
  callCount: number;
  preferences: ModelPreferences | undefined;
  controller: Pick<AbortController, 'signal'>;
  output: RunOutput;
  persistence: RunOutputPersistence;
  notify: (event: RunEvent) => void;
  trace: RunTrace;
}): Promise<ModelStepResult> {
  const {
    input,
    record,
    stepId,
    stepOrdinal,
    stepTools,
    options,
    messages,
    interaction,
    consecutiveMissingToolCalls,
    preferences,
    controller,
    output,
    persistence,
    notify,
    trace,
  } = args;
  let { observedTokens, callCount } = args;
  let status: 'completed' | 'failed' | 'cancelled' = 'failed';
  let errorCode: string | undefined = 'invalid-response';
  let boundaryError: string | undefined;
  const { startPart, endPart, appendText, flushTrailing } = output;
  const parts = output.parts;
  const identity = {
    sessionId: record.sessionId,
    runId: record.runId,
    messageId: record.outputMessageId,
  };
  output.beginStep();
  trace('run.model-step', { stepId, stepOrdinal, tools: !!stepTools, callCount });
  const stepStart = parts.length;
  const calls = new Map<string, PendingToolCall>();
  let finished = false;
  let responseMessages: ModelMessage[] | undefined;
  let modelMessages: readonly ModelMessage[] = [];
  let skillPreloadTokens = 0;
  let knowledgeBudget = {
    contextWindow: input.model.contextWindow,
    outputReserve: input.model.contextOutputReserve ?? input.model.maxOutputTokens,
    observedTokens,
    toolTokens: 0,
    instructionTokens: 0,
  };
  const result = (): ModelStepResult => ({
    outcome:
      output.boundaryError || boundaryError
        ? failedOutcome(output.boundaryError ?? boundaryError)
        : status === 'completed'
          ? { status: 'completed' }
          : status === 'cancelled'
            ? { status: 'cancelled' }
            : failedOutcome(errorCode),
    calls,
    responseMessages,
    observedTokens,
    skillPreloadTokens,
    knowledgeBudget,
    modelMessages,
    stepStart,
    callCount,
  });
  if (stepTools)
    await confirmToolWrite(() =>
      stepTools.store.beginModelStep({
        runId: record.runId,
        stepId,
        ordinal: stepOrdinal,
      }),
    );
  const checkpoint = persistence.checkpoint;
  const beginCall = async (id: string, name: string) => {
    const existing = calls.get(id);
    if (existing) {
      if (name !== existing.part.tool?.name) {
        boundaryError = 'tool-unavailable';
        throw new RunBoundaryError(boundaryError);
      }
      return existing;
    }
    if (
      !stepTools ||
      !stepTools.definitions.some((definition) => definition.name === name) ||
      !id ||
      id.length > 192
    ) {
      boundaryError = 'tool-unavailable';
      throw new RunBoundaryError(boundaryError);
    }
    if (parts.length >= MAX_MESSAGE_PARTS) throw new Error('invalid-content-sequence');
    await checkpoint();
    const executionId = randomUUID();
    const part = output.addToolPart({ executionId, stepId, callId: id, name: name as ToolName });
    callCount++;
    const saved = await persistence.beginTool(stepTools!.store, {
      executionId,
      name: name as ToolName,
      runId: record.runId,
      stepId,
      callId: id,
      messageId: record.outputMessageId,
      partId: part.partId,
      ordinal: part.ordinal,
    });
    const entry = {
      part,
      record: saved,
      input: undefined as unknown,
      invalid: false,
      ready: false,
    };
    calls.set(id, entry);
    output.publishStarted(part);
    return entry;
  };
  const modelContext = await args.modelContext();
  const requestMessages =
    stepTools?.definitions.reduce<readonly ModelMessage[]>(
      (current, tool) => tool.projectModelMessages?.(current) ?? current,
      messages,
    ) ?? messages;
  const preparedMessages = options.tools?.prepareModelMessages
    ? await options.tools.prepareModelMessages(
        record,
        requestMessages,
        controller.signal,
        input.model.imageInputSupported === true,
        input.model.imageRoute,
      )
    : requestMessages;
  if (controller.signal.aborted) return result();
  // 用户附件图片的占位只能由应用层的图片准备替换；残留到编码阶段说明路径未经图片服务，直接失败。
  if (
    preparedMessages.some(
      (message) =>
        message.role === 'user' &&
        Array.isArray(message.content) &&
        message.content.some(
          (part) =>
            (part as { providerOptions?: { limea?: Record<string, unknown> } }).providerOptions
              ?.limea?.['attachmentImage'] !== undefined,
        ),
    )
  )
    throw new FileReadError('attachment-image-unprepared');
  modelMessages = modelContext.length
    ? isTeamDirectSession(record.sessionId)
      ? [...modelContext, ...preparedMessages]
      : [...preparedMessages, ...modelContext]
    : preparedMessages;
  let projectUserMessageIndex: number | undefined;
  if (args.projectInstructions) {
    const marked = modelMessages.flatMap((message, index) =>
      projectInstructionsUserMessage in message ? [index] : [],
    );
    const [index] = marked;
    if (marked.length === 1 && index !== undefined && modelMessages[index]?.role === 'user')
      projectUserMessageIndex = index;
    else trace('run.project-instructions-skipped', { reason: 'user-message-unavailable' });
    if (marked.length)
      modelMessages = modelMessages.map((message) => {
        if (!(projectInstructionsUserMessage in message)) return message;
        const { [projectInstructionsUserMessage]: _marker, ...unmarked } = message;
        return unmarked;
      });
  }
  // Knowledge is admitted only after image preparation and all runtime context have been added.
  const hasKnowledge = knowledgeMessageBytes(modelMessages) > 0;
  let knowledgeToolTokens = 0;
  if (
    stepTools &&
    (hasKnowledge ||
      stepTools.definitions.some((definition) => isBudgetedContextTool(definition.name)))
  ) {
    const toolEstimates = await Promise.all(
      stepTools.definitions.map(async (definition) => {
        const descriptions = [
          definition.description,
          ...Object.values(definition.descriptionByLanguage ?? {}),
        ];
        const descriptionTokens = Math.max(
          ...descriptions.map((description) => estimateContextTokens(description)),
        );
        const schemas = [
          ...new Set([
            definition.inputSchema,
            ...Object.values(definition.inputSchemaByLanguage ?? {}),
          ]),
        ];
        const schemaTokens = await Promise.all(
          schemas.map(async (schema) => estimateContextTokens(await asSchema(schema).jsonSchema)),
        );
        return (
          estimateContextTokens(definition.name) +
          descriptionTokens +
          Math.max(...schemaTokens) +
          16
        );
      }),
    );
    knowledgeToolTokens = toolEstimates.reduce((sum, tokens) => sum + tokens, 0);
  }
  knowledgeBudget = {
    contextWindow: input.model.contextWindow,
    outputReserve: input.model.contextOutputReserve ?? input.model.maxOutputTokens,
    observedTokens,
    toolTokens: knowledgeToolTokens,
    instructionTokens: interaction ? estimateContextTokens(interaction.instruction) : 0,
  };
  const knowledgeFailure = knowledgeContextFailure({
    ...knowledgeBudget,
    messages: modelMessages,
  });
  if (knowledgeFailure) {
    boundaryError = knowledgeFailure;
    errorCode = knowledgeFailure;
    trace('run.knowledge-context-limit', {
      reason: knowledgeFailure,
      stepOrdinal,
      bytes: knowledgeMessageBytes(modelMessages),
    });
    return result();
  }
  // 图片预处理可能在响应头之前耗尽文本预算；只扩大实际携带图片的这一步。
  const timeoutMs =
    options.retryPolicy?.timeoutMs ??
    preferences?.timeoutMs ??
    (modelMessages.some(
      (message) =>
        message.role === 'user' &&
        Array.isArray(message.content) &&
        message.content.some((part) => part.type === 'file' && part.mediaType.startsWith('image/')),
    )
      ? MODEL_IMAGE_STEP_TIMEOUT_MS
      : MODEL_STEP_TIMEOUT_MS);
  await args.beforeRequest?.();
  if (controller.signal.aborted) return result();
  for await (const event of input.model.stream({
    sessionId: record.sessionId,
    messages: modelMessages,
    runtimeSuffixStart: preparedMessages.length,
    ...(args.humanPrompt === undefined ? {} : { humanPrompt: args.humanPrompt }),
    ...(args.skillPreload
      ? {
          skillPreload: args.skillPreload,
          onSkillPreloadPrepared: (prepared) => {
            modelMessages = prepared.messages;
            skillPreloadTokens = prepared.tokens;
          },
        }
      : {}),
    ...(args.projectInstructions && projectUserMessageIndex !== undefined
      ? {
          projectInstructions: {
            text: args.projectInstructions,
            userMessageIndex: projectUserMessageIndex,
          },
        }
      : {}),
    ...(options.prepareModelContext
      ? {
          prepareContext: options.prepareModelContext(record, stepId),
          onContextPrepared: (prepared) => {
            modelMessages = prepared.messages;
            options.onModelContextPrepared?.(record, stepId, prepared.receipt);
          },
        }
      : {}),
    ...(interaction
      ? {
          exclusiveTools: true,
          interactionInstructions:
            interaction.instruction +
            (consecutiveMissingToolCalls > 0
              ? '\n上一条响应未完成本回合动作。请调用当前开放的工具，使用最新状态参数，不要只回复文字。'
              : ''),
        }
      : {}),
    ...(interaction?.required && consecutiveMissingToolCalls > 0
      ? { toolChoice: { type: 'tool' as const, toolName: interaction.toolNames[0]! } }
      : {}),
    signal: controller.signal,
    timeoutMs,
    ...(options.attempts && input.model.supportsRequestRetry
      ? {
          attemptLifecycle: createModelAttemptLifecycle({
            store: options.attempts,
            runId: record.runId,
            sessionId: record.sessionId,
            stepId,
            stepOrdinal,
            signal: controller.signal,
            ...options.retryPolicy,
            timeoutMs,
            recoverReasoning: async (attempt, retryState) => {
              if (
                controller.signal.aborted ||
                persistence.failed ||
                output.boundaryError ||
                boundaryError ||
                calls.size ||
                output.attemptId !== attempt.attemptId ||
                !options.attempts?.recoverModelAttempt
              )
                return null;
              return persistence.recoverAttempt({
                prepare() {
                  if (controller.signal.aborted) return false;
                  const own = parts.filter((part) => part.attemptId === attempt.attemptId);
                  if (
                    !own.length ||
                    own.some((part) => part.kind !== 'reasoning' || part.recoveryExcluded)
                  )
                    return false;
                  for (const part of own) {
                    if (!flushTrailing(part)) return false;
                    endPart(part, 'failed');
                  }
                  return !output.boundaryError && !boundaryError && !controller.signal.aborted;
                },
                write(snapshot) {
                  return options.attempts!.recoverModelAttempt!({
                    ...snapshot,
                    parts: snapshot.parts,
                    runId: record.runId,
                    attemptId: attempt.attemptId,
                    retryState,
                  });
                },
                confirmed() {
                  output.excludeAttempt(attempt.attemptId);
                },
              });
            },
            ...(options.tools?.modelAttempt
              ? {
                  onAttempt: (attempt) =>
                    options.tools!.modelAttempt!(record, attempt.attemptId, modelMessages),
                }
              : {}),
            ...(preferences ? { maxAttempts: preferences.retryCount + 1 } : {}),
          }),
        }
      : {}),
    // 工作区归属也用于只读文件引用；传递上下文不应取决于模型是否开放工具。
    ...(input.workspaceRoot ? { workspaceRoot: input.workspaceRoot } : {}),
    ...(stepTools?.definitions.length
      ? {
          tools: stepTools.definitions,
          allowToolCalls: true,
        }
      : {}),
  })) {
    if ('state' in event) {
      output.setAttempt(event.state.attemptId);
      notify({ ...identity, type: 'model-request-updated', state: event.state });
      continue;
    }
    if (controller.signal.aborted) break;
    if (event.type === 'native-search') {
      output.recordSearch(event.observation, stepId);
      continue;
    }
    if (event.type === 'tool-input-start') {
      await beginCall(event.id, event.name);
      continue;
    }
    if (event.type === 'tool-input-delta') {
      const entry = calls.get(event.id);
      if (!entry || entry.part.state !== 'streaming') throw new Error('invalid-tool-sequence');
      if (!output.appendDelta(entry.part, event.delta)) break;
      continue;
    }
    if (event.type === 'tool-input-end') {
      const entry = calls.get(event.id);
      if (!entry) throw new Error('invalid-tool-sequence');
      if (!flushTrailing(entry.part)) break;
      endPart(entry.part, 'complete');
      continue;
    }
    if (event.type === 'tool-call') {
      const entry = await beginCall(event.id, event.name);
      if (entry.ready) {
        if (JSON.stringify(entry.input) !== JSON.stringify(event.input))
          throw new Error('duplicate-tool-conflict');
        continue;
      }
      if (!entry.part.text && entry.part.state === 'streaming') {
        if (!appendText(entry.part, JSON.stringify(event.input) ?? 'null')) break;
      }
      if (!flushTrailing(entry.part)) break;
      endPart(entry.part, 'complete');
      entry.input = event.input;
      entry.invalid = event.invalid ?? false;
      entry.ready = true;
      continue;
    }
    if (event.type === 'text-start' || event.type === 'reasoning-start') {
      startPart(event.type === 'text-start' ? 'text' : 'reasoning', event.id);
      continue;
    }
    if (event.type === 'text-end' || event.type === 'reasoning-end') {
      const kind = event.type === 'text-end' ? 'text' : 'reasoning';
      const part = output.findPart(kind, event.id);
      if (!part || part.state !== 'streaming') throw new Error('invalid-content-sequence');
      if (!flushTrailing(part)) break;
      endPart(part, 'complete');
      continue;
    }
    if (event.type === 'text-delta' || event.type === 'reasoning-delta') {
      const kind = event.type === 'text-delta' ? 'text' : 'reasoning';
      const part =
        output.findPart(kind, event.id ?? 'legacy-text') ??
        (event.type === 'text-delta' && event.id === undefined
          ? startPart('text', 'legacy-text')
          : undefined);
      if (!part || part.state !== 'streaming') throw new Error('invalid-content-sequence');
      if (!output.appendDelta(part, event.delta)) break;
      continue;
    }
    if (event.type === 'finish') {
      observedTokens =
        event.usage?.inputTokens == null
          ? undefined
          : event.usage.inputTokens + (event.usage.outputTokens ?? 0);
      trace('run.model-finish', {
        stepId,
        stepOrdinal,
        finishReason: event.finishReason,
        toolCalls: event.toolCalls,
        callCount: calls.size,
      });
      status = 'completed';
      errorCode = undefined;
      finished = true;
      responseMessages = event.responseMessages;
      const completionFailure = modelCompletionFailure({
        finishReason: event.finishReason,
        hasText: false,
        hasToolCalls: false,
        allowEmpty: true,
      });
      if (completionFailure) {
        status = 'failed';
        errorCode = completionFailure;
      }
      if (event.toolCalls && !calls.size) {
        status = 'failed';
        errorCode = 'invalid-response';
      }
    } else if (event.type === 'aborted') {
      trace('run.model-aborted', { stepId, reason: event.reason });
      status = event.reason === 'cancelled' ? 'cancelled' : 'failed';
      errorCode = event.reason === 'timeout' ? 'model-timeout' : undefined;
    } else {
      trace('run.model-error', { stepId, code: event.code });
      errorCode = event.code;
    }
    break;
  }
  if (!finished || status !== 'completed' || controller.signal.aborted) return result();
  if ([...calls.values()].some((entry) => !entry.ready)) {
    status = 'failed';
    errorCode = 'invalid-tool-input';
    return result();
  }
  for (const part of parts.slice(stepStart))
    if (part.state === 'streaming') {
      if (!flushTrailing(part)) break;
      endPart(part, 'complete');
    }
  if (output.boundaryError || boundaryError) {
    status = 'failed';
    errorCode = output.boundaryError ?? boundaryError;
    return result();
  }
  await checkpoint();
  if (stepTools) await confirmToolWrite(() => stepTools.store.finishModelStep(stepId));

  return result();
}
