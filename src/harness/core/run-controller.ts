import { asSchema } from '@ai-sdk/provider-utils';
import {
  knowledgeMessageBytes,
  knowledgeContextFailure,
  remainingKnowledgeBudgetBytes,
  isBudgetedContextTool,
} from '../../shared/knowledge-context-budget.ts';
import { isAgentTool } from '../../shared/contracts/subagents.ts';
import { knowledgeErrorReference } from '../../shared/contracts/tools/knowledge.ts';
import type { RunCoordination } from '../ports/run-coordination.ts';
import { modeAllowsTool } from '../../shared/conversation-modes.ts';
import { createPrivateModel } from './private-model.ts';
import { modelCompletionFailure } from './model-completion.ts';
import { nativeSearchObservationSchema } from '../../shared/contracts/tools/web-search.ts';
import { randomUUID } from 'node:crypto';
import type { ModelMessage } from 'ai';
import type { ModelImageRoute } from '../ports/image-request.ts';
import { FileReadError } from '../ports/file-reader.ts';
import {
  MODEL_IMAGE_STEP_TIMEOUT_MS,
  MODEL_STEP_TIMEOUT_MS,
} from '../../shared/contracts/model-attempts.ts';
import type { ChatMessagePart, ChatMessagePartState } from '../../shared/contracts/chat.ts';
import {
  MAX_MESSAGE_OUTPUT_BYTES,
  MAX_MESSAGE_PARTS,
} from '../../shared/contracts/message-limits.ts';
import type { ModelDriver } from '../ports/model-driver.ts';
import { compactionThreshold, estimateContextTokens } from './context-usage.ts';
import type { ModelAttemptStore } from '../ports/model-attempt-store.ts';
import {
  createModelAttemptLifecycle,
  ModelAttemptStorageError,
} from './model-attempt-lifecycle.ts';
import type { PermissionMode } from '../../shared/contracts/workspaces.ts';
import type { ToolScope } from '../ports/tool.ts';
import {
  modelVisibleToolResult,
  summarizeToolResult,
  type ToolName,
} from '../../shared/contracts/tools/tool.ts';
import type { RunEvent } from '../ports/run-events.ts';
import type { ContextCompactionProgress } from '../../shared/contracts/context-compaction.ts';
import type { FinishRun, RunRecord, RunStore } from '../ports/run-store.ts';

import type { ToolDefinition } from '../ports/tool.ts';
import type { ToolExecution, ToolStore } from '../ports/tool-store.ts';
import { toolInputMaxBytes } from '../../shared/contracts/tools/file-mutation.ts';
import { dispatchTool, confirmToolWrite, ToolStorageError } from '../tools/dispatcher.ts';

const PERSIST_INTERVAL_MS = 250;

/** 截断仅保留预算内的完整字符，不能保存半个 UTF-8 字符或代理对。 */
function boundedPrefix(text: string, budget: number): string {
  let bytes = 0;
  let length = 0;
  for (const character of text) {
    const point = character.codePointAt(0)!;
    const size = point <= 0x7f ? 1 : point <= 0x7ff ? 2 : point <= 0xffff ? 3 : 4;
    if (bytes + size > budget) break;
    bytes += size;
    length += character.length;
  }
  return text.slice(0, length);
}

export class HarnessError extends Error {
  readonly code: 'harness-closed' | 'conversation-storage-failed';
  constructor(code: 'harness-closed' | 'conversation-storage-failed') {
    super(code === 'harness-closed' ? '运行内核正在关闭' : '运行终态未能确认保存');
    this.code = code;
    this.name = 'HarnessError';
  }
}

export interface StartRun {
  agentTaskId?: string;
  origin?: 'automation';
  admitted?: (run: RunRecord) => Promise<void>;
  requiredTool?: string;
  conversationMode?: import('../../shared/conversation-modes.ts').ActiveConversationMode;
  characterId?: string;
  /** step 边界重建 Driver：stepOrdinal=0 在首步前调用，其后每个 step 开头再调用一次。 */
  prepareModel?: (
    runId: string,
    searchPlan?: NonNullable<RunRecord['searchPlan']>,
    stepOrdinal?: number,
  ) => Promise<ModelDriver>;
  /** 本轮生效的思考档位；由存储层固化进会话，作为后续轮次的会话活值。 */
  reasoningLevel?: string;
  shellSnapshot?: import('../../shared/contracts/commands.ts').ShellSnapshot;
  source?: 'user' | 'command-notification';
  notificationExecutions?: string[];
  sessionId: string;
  title?: string;
  requestKey: string;
  content: string;
  modelRef: string;
  loadHistory: (
    inputMessageId: string,
    context: {
      runId: string;
      model: ModelDriver;
      signal: AbortSignal;
      reportContextCompaction: (state: ContextCompactionProgress) => void;
      observedTokens?: number;
      additionalTokens?: number;
      preferences?: import('../../shared/contracts/model-preferences.ts').ModelPreferences;
    },
  ) => Promise<readonly ModelMessage[]>;
  model: ModelDriver;
  workspaceRoot?: string;
  workspaceId?: string;
  permissionMode?: PermissionMode;
  createSession?: boolean;
}

export function createRunController(options: {
  coordination?: RunCoordination;
  attempts?: ModelAttemptStore;
  retryPolicy?: { timeoutMs?: number; baseDelayMs?: number };
  readModelPreferences?: () => Promise<
    import('../../shared/contracts/model-preferences.ts').ModelPreferences
  >;
  store: RunStore;
  emit: (event: RunEvent) => void;
  onDiagnostic?: (event: string, detail: unknown) => void;
  tools?: {
    definitions: readonly ToolDefinition[];
    dynamicDefinitions?: (run: RunRecord) => readonly ToolDefinition[];
    interactionPolicy?: (run: RunRecord) => Promise<{
      revision: string;
      toolNames: string[];
      required: boolean;
      instruction: string;
    } | null>;
    finished?: (run: RunRecord) => Promise<void>;
    store: ToolStore;
    readConnectionWriteStatus?: (
      executionId: string,
    ) => Promise<'pending' | 'completed' | 'failed' | 'unknown' | 'resolved' | null>;
    modelContext?: (run: RunRecord) => Promise<readonly ModelMessage[]>;
    projectMessages?: (
      run: RunRecord,
      messages: readonly ModelMessage[],
    ) => Promise<readonly ModelMessage[]>;
    modelAttempt?: (
      run: RunRecord,
      attemptId: string,
      messages: readonly ModelMessage[],
    ) => Promise<void>;
    prepareModelMessages?: (
      run: RunRecord,
      messages: readonly ModelMessage[],
      signal: AbortSignal,
      imageInputSupported: boolean,
      imageRoute?: ModelImageRoute,
    ) => Promise<readonly ModelMessage[]>;
    authorize?: (
      run: RunRecord,
      record: ToolExecution,
      signal: AbortSignal,
      onPending: () => Promise<void>,
    ) => Promise<ToolScope>;
    acquireWrite?: (
      run: RunRecord,
      tool: ToolExecution,
      signal: AbortSignal,
    ) => Promise<() => void>;
    release?: (runId: string) => void;
  };
}) {
  const active = new Map<string, { controller: AbortController; done: Promise<void> }>();
  const admissions = new Set<Promise<RunRecord>>();
  let closed = false;
  let disposal: Promise<void> | undefined;
  let unconfirmed = false;
  const diagnose = (event: string, detail: unknown): void => {
    try {
      options.onDiagnostic?.(event, detail);
    } catch {
      /* 诊断不改变运行状态。 */
    }
  };

  const notify = (event: RunEvent): void => {
    try {
      options.emit(event);
    } catch {
      // 订阅方断开不改变数据库事实；重新连接后从仓储读取结果。
    }
  };

  const execute = async (
    input: StartRun,
    record: RunRecord,
    controller: AbortController,
    preferences?: import('../../shared/contracts/model-preferences.ts').ModelPreferences,
  ): Promise<void> => {
    let content = '';
    let outputBytes = 0;
    const parts: ChatMessagePart[] = [];
    const modelParts = new Map<string, ChatMessagePart>();
    const trailingSurrogates = new Map<string, string>();
    let changes = 0;
    let persistedChanges = 0;
    let revision = 0;
    let attemptedRevision = 0;
    let persistFailed = false;
    let pendingWrite: Promise<void> | undefined;
    let recoveryInProgress = false;
    let status: FinishRun['status'] = 'failed';
    let boundaryError: string | undefined;
    let currentAttemptId: string | null = null;
    let errorCode: string | undefined = 'invalid-response';
    const encoder = new TextEncoder();
    const identity = {
      sessionId: record.sessionId,
      runId: record.runId,
      messageId: record.outputMessageId,
    };
    const trace = (event: string, detail: Record<string, unknown> = {}) =>
      diagnose(event, { ...identity, ...detail });
    trace('run.start', { model: input.modelRef });
    const startPart = (kind: ChatMessagePart['kind'], id: string): ChatMessagePart => {
      const key = `${kind}:${id}`;
      if (
        parts.some(
          (part) => part.kind !== 'tool' && part.kind !== 'search' && part.state === 'streaming',
        ) ||
        parts.length >= MAX_MESSAGE_PARTS
      )
        throw new Error('invalid-content-sequence');
      const part: ChatMessagePart = {
        partId: randomUUID(),
        kind,
        ordinal: parts.length,
        text: '',
        state: 'streaming',
        startedAt: Date.now(),
        endedAt: null,
        ...(currentAttemptId ? { attemptId: currentAttemptId } : {}),
      };
      parts.push(part);
      modelParts.set(key, part);
      changes++;
      notify({ ...identity, type: 'part-started', part: { ...part } });
      return part;
    };
    const endPart = (part: ChatMessagePart, state: ChatMessagePartState): void => {
      if (part.state !== 'streaming') return;
      part.state = state;
      part.endedAt = Math.max(part.startedAt, Date.now());
      changes++;
      notify({ ...identity, type: 'part-ended', part: { ...part } });
    };
    const notifyUnconfirmed = (): void => {
      unconfirmed = true;
      notify({
        type: 'run-unconfirmed',
        sessionId: record.sessionId,
        runId: record.runId,
        messageId: record.outputMessageId,
        errorCode: 'conversation-storage-failed',
        parts: structuredClone(parts),
      });
    };

    const appendText = (part: ChatMessagePart, value: string): boolean => {
      if (!value) return true;
      const deltaBytes = encoder.encode(value).byteLength;
      const toolInput = part.kind === 'tool';
      const used = toolInput ? encoder.encode(part.text).byteLength : outputBytes;
      const maximum = toolInput
        ? toolInputMaxBytes(part.tool?.name ?? '')
        : MAX_MESSAGE_OUTPUT_BYTES;
      const truncated = used + deltaBytes > maximum;
      const delta = truncated ? boundedPrefix(value, maximum - used) : value;
      const partOffset = part.text.length;
      part.text += delta;
      if (!toolInput) outputBytes += encoder.encode(delta).byteLength;
      if (part.tool) part.tool.inputText = part.text;
      changes++;
      if (delta)
        notify({ ...identity, type: 'part-delta', partId: part.partId, offset: partOffset, delta });
      if (part.kind === 'text') {
        const offset = content.length;
        content += delta;
        if (delta) notify({ ...identity, type: 'output-delta', offset, delta });
      }
      if (truncated) {
        status = 'failed';
        errorCode = toolInput ? 'tool-input-too-large' : 'model-output-too-large';
        boundaryError = errorCode;
        endPart(part, 'truncated');
        return false;
      }
      return true;
    };
    const flushTrailing = (part: ChatMessagePart): boolean => {
      const trailing = trailingSurrogates.get(part.partId);
      trailingSurrogates.delete(part.partId);
      return !trailing || appendText(part, trailing.toWellFormed());
    };

    const persist = (): Promise<void> => {
      if (recoveryInProgress) return pendingWrite ?? Promise.resolve();
      if (pendingWrite) return pendingWrite;
      if (persistFailed || changes === persistedChanges) return Promise.resolve();
      const snapshot = structuredClone(parts);
      const snapshotChanges = changes;
      const nextRevision = revision + 1;
      attemptedRevision = nextRevision;
      pendingWrite = (async () => {
        try {
          await options.store.saveOutput({
            runId: record.runId,
            revision: nextRevision,
            parts: snapshot,
          });
          revision = nextRevision;
          persistedChanges = snapshotChanges;
        } catch (error) {
          trace('run.save-output-error', { error, revision: nextRevision });
          persistFailed = true;
          controller.abort();
        }
      })().finally(() => {
        pendingWrite = undefined;
      });
      return pendingWrite;
    };
    // 一次最多一个在途快照；存储较慢时合并增量，避免累积快照队列。
    const timer = setInterval(() => {
      void persist();
    }, PERSIST_INTERVAL_MS);

    try {
      await input.admitted?.(record);
      await options.coordination?.started(record, controller.signal);
      if (controller.signal.aborted) {
        status = 'cancelled';
        errorCode = undefined;
      } else {
        if (input.prepareModel)
          input = {
            ...input,
            model: await input.prepareModel(record.runId, record.searchPlan ?? undefined, 0),
          };
        if (controller.signal.aborted) return;
        // 先取得同会话运行权，再读历史，避免读完历史后才抢占运行导致上下文陈旧。
        let history: readonly ModelMessage[];
        try {
          history = await input.loadHistory(record.inputMessageId, {
            runId: record.runId,
            model: input.model,
            signal: controller.signal,
            reportContextCompaction: (state) =>
              notify({ ...identity, type: 'context-compaction-updated', state }),
            ...(preferences ? { preferences } : {}),
          });
        } catch (error) {
          if (controller.signal.aborted) {
            status = 'cancelled';
            errorCode = undefined;
            return;
          }
          trace('run.load-history-error', { error });
          errorCode =
            error instanceof Error && error.name === 'ContextHistoryTooLargeError'
              ? 'context-history-too-large'
              : error instanceof Error && error.name === 'ContextNoBoundaryError'
                ? 'context-no-compressible-history'
                : error instanceof Error && error.name === 'ContextOutputLimitError'
                  ? 'context-output-limit-too-large'
                  : error instanceof Error && error.name === 'ContextCompactionLimitError'
                    ? 'context-compaction-limit'
                    : error instanceof Error && error.name === 'ContextCompactionError'
                      ? 'context-compaction-failed'
                      : 'conversation-storage-failed';
          return;
        }
        if (controller.signal.aborted) return;
        const messages: ModelMessage[] = [...history, { role: 'user', content: input.content }];
        let historyLength = history.length;
        let observedTokens: number | undefined;
        // 特性过滤跟随当前 Driver：轮中换模型后，工具与图片输入能力在下一个 step 重判。
        // WebSearch 的开关与本步 Driver 的搜索计划同源（运行记录的 searchPlan 取自首步
        // Driver），换模型后搜索方式跟随新连接，工具列表与系统提示词不会各说各话。
        const enabledToolsFor = (driver: ModelDriver) =>
          driver.toolsSupported && options.tools
            ? {
                ...options.tools,
                definitions: [
                  ...options.tools.definitions.filter(
                    (tool) =>
                      (Boolean(input.workspaceRoot) || isBudgetedContextTool(tool.name)) &&
                      (options.coordination?.permits(record, tool.name) ??
                        !isAgentTool(tool.name)) &&
                      modeAllowsTool(
                        record.conversationMode ?? input.conversationMode ?? 'work',
                        tool.name,
                      ) &&
                      (tool.name !== 'WebSearch' || driver.searchPlan?.mode === 'external') &&
                      (tool.name !== 'ReadImage' || driver.imageInputSupported === true),
                  ),
                  ...(input.workspaceRoot
                    ? (options.tools.dynamicDefinitions?.(record) ?? [])
                    : []
                  ).filter((tool) => options.coordination?.permits(record, tool.name) ?? true),
                ],
              }
            : undefined;
        let enabledTools = enabledToolsFor(input.model);
        let callCount = 0;
        let initialTool = input.requiredTool;
        let policyRevision: string | undefined;
        let consecutiveMissingToolCalls = 0;
        // 不按固定次数截断；无工具调用时自然完成，取消与失败沿各自路径结束。
        for (let stepOrdinal = 0; !controller.signal.aborted; stepOrdinal++) {
          // 轮中切换在 step 边界生效：重解析只发生在下一次模型调用前，进行中的调用不受影响。
          if (stepOrdinal > 0 && input.prepareModel) {
            input = {
              ...input,
              model: await input.prepareModel(
                record.runId,
                record.searchPlan ?? undefined,
                stepOrdinal,
              ),
            };
            enabledTools = enabledToolsFor(input.model);
            trace('run.step-model', {
              stepOrdinal,
              tools: input.model.toolsSupported,
              images: input.model.imageInputSupported === true,
            });
          }
          if (controller.signal.aborted) break;
          status = 'failed';
          errorCode = 'invalid-response';
          const stepId = randomUUID();
          const observations =
            (await options.coordination?.beforeStep(record, stepId, parts.length)) ?? [];
          messages.push(...observations);
          if (options.tools?.projectMessages) {
            const before = estimateContextTokens(messages);
            const projected = await options.tools.projectMessages(record, messages);
            messages.splice(0, messages.length, ...projected);
            if (observedTokens !== undefined)
              observedTokens = Math.max(
                0,
                observedTokens - Math.max(0, before - estimateContextTokens(messages)),
              );
          }
          const estimatedTokens = Math.max(observedTokens ?? 0, estimateContextTokens(messages));
          if (
            stepOrdinal > 0 &&
            input.model.contextWindow &&
            estimatedTokens >=
              compactionThreshold(
                input.model.contextWindow,
                preferences?.contextCompactThresholdPercent ?? 80,
                input.model.contextOutputReserve ?? input.model.maxOutputTokens,
              )
          ) {
            const nextHistory = await input.loadHistory(record.inputMessageId, {
              runId: record.runId,
              model: input.model,
              signal: controller.signal,
              observedTokens: estimatedTokens,
              reportContextCompaction: (state) =>
                notify({ ...identity, type: 'context-compaction-updated', state }),
              additionalTokens: estimateContextTokens(messages.slice(historyLength)),
              ...(preferences ? { preferences } : {}),
            });
            const previousEstimate = estimateContextTokens(messages);
            messages.splice(0, historyLength, ...nextHistory);
            historyLength = nextHistory.length;
            if (observedTokens !== undefined)
              observedTokens = Math.max(
                0,
                observedTokens - Math.max(0, previousEstimate - estimateContextTokens(messages)),
              );
          }
          enabledTools = enabledToolsFor(input.model);
          const interaction =
            (await options.tools?.interactionPolicy?.(record)) ??
            (initialTool
              ? {
                  revision: `initial:${initialTool}`,
                  toolNames: [initialTool],
                  required: true,
                  instruction: '用户通过插件入口请求开始交互。请调用指定工具开始。',
                }
              : null);
          if (interaction?.revision !== policyRevision) {
            policyRevision = interaction?.revision;
            consecutiveMissingToolCalls = 0;
          }
          if (interaction) {
            if (enabledTools)
              enabledTools = {
                ...enabledTools,
                definitions: enabledTools.definitions.filter((tool) =>
                  interaction.toolNames.includes(tool.name),
                ),
              };
            if (
              interaction.required &&
              (!enabledTools?.definitions.length || consecutiveMissingToolCalls >= 2)
            ) {
              boundaryError = 'plugin-tool-required';
              throw new Error(boundaryError);
            }
          }
          // 闭包里不能安全收窄可变的 enabledTools，先固定为本步快照。
          const stepTools = enabledTools;
          modelParts.clear();
          currentAttemptId = null;
          trace('run.model-step', { stepId, stepOrdinal, tools: !!stepTools, callCount });
          const stepStart = parts.length;
          const calls = new Map<
            string,
            {
              part: ChatMessagePart;
              record: ToolExecution;
              input: unknown;
              invalid: boolean;
              ready: boolean;
            }
          >();
          let finished = false;
          let responseMessages: ModelMessage[] | undefined;
          if (stepTools)
            await confirmToolWrite(() =>
              stepTools.store.beginModelStep({
                runId: record.runId,
                stepId,
                ordinal: stepOrdinal,
              }),
            );
          const checkpoint = async () => {
            await pendingWrite;
            await persist();
            if (persistFailed) throw new ToolStorageError();
          };
          const beginCall = async (id: string, name: string) => {
            const existing = calls.get(id);
            if (existing) {
              if (name !== existing.part.tool?.name) {
                boundaryError = 'tool-unavailable';
                throw new Error(boundaryError);
              }
              return existing;
            }
            if (
              !enabledTools ||
              !enabledTools.definitions.some((definition) => definition.name === name) ||
              !id ||
              id.length > 192
            ) {
              boundaryError = 'tool-unavailable';
              throw new Error(boundaryError);
            }
            if (parts.length >= MAX_MESSAGE_PARTS) throw new Error('invalid-content-sequence');
            await checkpoint();
            const executionId = randomUUID();
            const part: ChatMessagePart = {
              partId: randomUUID(),
              kind: 'tool',
              ordinal: parts.length,
              text: '',
              state: 'streaming',
              startedAt: Date.now(),
              endedAt: null,
              tool: {
                executionId,
                stepId,
                callId: id,
                name: name as ToolName,
                status: 'input-streaming',
                inputText: '',
                startedAt: null,
                finishedAt: null,
              },
            };
            parts.push(part);
            changes++;
            callCount++;
            const snapshotChanges = changes;
            const nextRevision = revision + 1;
            attemptedRevision = nextRevision;
            let saved: ToolExecution | undefined;
            pendingWrite = (async () => {
              try {
                saved = await enabledTools.store.beginTool({
                  executionId,
                  name: name as ToolName,
                  runId: record.runId,
                  stepId,
                  callId: id,
                  messageId: record.outputMessageId,
                  partId: part.partId,
                  ordinal: part.ordinal,
                  revision: nextRevision,
                  parts: structuredClone(parts),
                });
                revision = nextRevision;
                persistedChanges = snapshotChanges;
              } catch (error) {
                trace('run.begin-tool-error', { error, stepId, executionId });
                persistFailed = true;
                controller.abort();
              }
            })().finally(() => {
              pendingWrite = undefined;
            });
            await pendingWrite;
            if (!saved || persistFailed) throw new ToolStorageError();
            const entry = {
              part,
              record: saved,
              input: undefined as unknown,
              invalid: false,
              ready: false,
            };
            calls.set(id, entry);
            notify({ ...identity, type: 'part-started', part: structuredClone(part) });
            return entry;
          };
          const modelContext = [
            ...((await stepTools?.modelContext?.(record)) ?? []),
            ...((await options.coordination?.context?.(record)) ?? []),
          ];
          const preparedMessages = options.tools?.prepareModelMessages
            ? await options.tools.prepareModelMessages(
                record,
                messages,
                controller.signal,
                input.model.imageInputSupported === true,
                input.model.imageRoute,
              )
            : messages;
          if (controller.signal.aborted) break;
          const modelMessages = modelContext.length
            ? [...preparedMessages, ...modelContext]
            : preparedMessages;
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
                  schemas.map(async (schema) =>
                    estimateContextTokens(await asSchema(schema).jsonSchema),
                  ),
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
          const knowledgeBudget = {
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
            break;
          }
          // 图片预处理可能在响应头之前耗尽文本预算；只扩大实际携带图片的这一步。
          const timeoutMs =
            options.retryPolicy?.timeoutMs ??
            preferences?.timeoutMs ??
            (modelMessages.some(
              (message) =>
                message.role === 'user' &&
                Array.isArray(message.content) &&
                message.content.some(
                  (part) => part.type === 'file' && part.mediaType.startsWith('image/'),
                ),
            )
              ? MODEL_IMAGE_STEP_TIMEOUT_MS
              : MODEL_STEP_TIMEOUT_MS);
          for await (const event of input.model.stream({
            messages: modelMessages,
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
                        persistFailed ||
                        boundaryError ||
                        calls.size ||
                        currentAttemptId !== attempt.attemptId ||
                        !options.attempts?.recoverModelAttempt
                      )
                        return null;
                      recoveryInProgress = true;
                      try {
                        await pendingWrite;
                        if (persistFailed) throw new ToolStorageError();
                        if (controller.signal.aborted) return null;
                        const own = parts.filter((part) => part.attemptId === attempt.attemptId);
                        if (
                          !own.length ||
                          own.some((part) => part.kind !== 'reasoning' || part.recoveryExcluded)
                        )
                          return null;
                        for (const part of own) {
                          if (!flushTrailing(part)) return null;
                          endPart(part, 'failed');
                        }
                        if (boundaryError || controller.signal.aborted) return null;
                        const nextRevision = Math.max(revision, attemptedRevision) + 1;
                        attemptedRevision = nextRevision;
                        const saved = await options.attempts.recoverModelAttempt({
                          runId: record.runId,
                          attemptId: attempt.attemptId,
                          revision: nextRevision,
                          parts: structuredClone(parts),
                          retryState,
                        });
                        revision = nextRevision;
                        for (const part of own) part.recoveryExcluded = true;
                        changes++;
                        persistedChanges = changes;
                        modelParts.clear();
                        trailingSurrogates.clear();
                        notify({
                          ...identity,
                          type: 'attempt-output-recovered',
                          parts: structuredClone(own),
                        });
                        return saved;
                      } finally {
                        recoveryInProgress = false;
                      }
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
              currentAttemptId = event.state.attemptId;
              notify({ ...identity, type: 'model-request-updated', state: event.state });
              continue;
            }
            if (controller.signal.aborted) break;
            if (event.type === 'native-search') {
              const observation = nativeSearchObservationSchema.safeParse(event.observation);
              if (!observation.success) continue;
              if (
                parts.filter((p) => p.kind === 'search').length >= 100 ||
                parts.length >= MAX_MESSAGE_PARTS
              )
                continue;
              const text = JSON.stringify({
                observation: observation.data,
                stepId,
                attemptId: currentAttemptId,
              });
              if (outputBytes + encoder.encode(text).byteLength > MAX_MESSAGE_OUTPUT_BYTES)
                continue;
              const now = Date.now();
              const part: ChatMessagePart = {
                partId: randomUUID(),
                kind: 'search',
                ordinal: parts.length,
                text,
                state: 'complete',
                startedAt: now,
                endedAt: now,
              };
              parts.push(part);
              outputBytes += encoder.encode(text).byteLength;
              changes++;
              notify({ ...identity, type: 'part-started', part: structuredClone(part) });
              continue;
            }
            if (event.type === 'tool-input-start') {
              await beginCall(event.id, event.name);
              continue;
            }
            if (event.type === 'tool-input-delta') {
              const entry = calls.get(event.id);
              if (!entry || entry.part.state !== 'streaming')
                throw new Error('invalid-tool-sequence');
              let delta = (trailingSurrogates.get(entry.part.partId) ?? '') + event.delta;
              trailingSurrogates.delete(entry.part.partId);
              const last = delta.charCodeAt(delta.length - 1);
              if (last >= 0xd800 && last <= 0xdbff) {
                trailingSurrogates.set(entry.part.partId, delta.slice(-1));
                delta = delta.slice(0, -1);
              }
              if (!appendText(entry.part, delta.toWellFormed())) break;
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
              const part = modelParts.get(`${kind}:${event.id}`);
              if (!part || part.state !== 'streaming') throw new Error('invalid-content-sequence');
              if (!flushTrailing(part)) break;
              endPart(part, 'complete');
              continue;
            }
            if (event.type === 'text-delta' || event.type === 'reasoning-delta') {
              const kind = event.type === 'text-delta' ? 'text' : 'reasoning';
              const key = `${kind}:${event.id ?? 'legacy-text'}`;
              const part =
                modelParts.get(key) ??
                (event.type === 'text-delta' && event.id === undefined
                  ? startPart('text', 'legacy-text')
                  : undefined);
              if (!part || part.state !== 'streaming') throw new Error('invalid-content-sequence');
              // JSON 文本增量可能切在 UTF-16 代理对中间；半个字符不能发布或落库。
              let delta = (trailingSurrogates.get(part.partId) ?? '') + event.delta;
              trailingSurrogates.delete(part.partId);
              const last = delta.charCodeAt(delta.length - 1);
              if (last >= 0xd800 && last <= 0xdbff) {
                trailingSurrogates.set(part.partId, delta.slice(-1));
                delta = delta.slice(0, -1);
              }
              if (!appendText(part, delta.toWellFormed())) break;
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
          if (!finished || status !== 'completed' || controller.signal.aborted) break;
          if ([...calls.values()].some((entry) => !entry.ready)) {
            status = 'failed';
            errorCode = 'invalid-tool-input';
            break;
          }
          for (const part of parts.slice(stepStart))
            if (part.state === 'streaming') {
              if (!flushTrailing(part)) break;
              endPart(part, 'complete');
            }
          if (boundaryError) {
            status = 'failed';
            errorCode = boundaryError;
            break;
          }
          await checkpoint();
          if (stepTools) await confirmToolWrite(() => stepTools.store.finishModelStep(stepId));
          await options.coordination?.afterStep(record, stepId);
          // A failed tool call still participates in the normal tool-result loop.
          // Only consecutive replies with no call consume the missing-call allowance.
          if (interaction?.required)
            consecutiveMissingToolCalls = calls.size ? 0 : consecutiveMissingToolCalls + 1;
          if (!calls.size) {
            const latest = await options.tools?.interactionPolicy?.(record);
            if (interaction?.required || (latest && latest.revision !== interaction?.revision)) {
              messages.push(
                ...(responseMessages ?? [
                  {
                    role: 'assistant' as const,
                    content: parts
                      .slice(stepStart)
                      .filter((p) => p.kind === 'text')
                      .map((p) => p.text)
                      .join(''),
                  },
                ]),
              );
              continue;
            }
            if (await options.coordination?.beforeComplete(record, controller.signal)) {
              messages.push(
                ...(responseMessages ?? [
                  {
                    role: 'assistant' as const,
                    content: parts
                      .slice(stepStart)
                      .filter((p) => p.kind === 'text')
                      .map((p) => p.text)
                      .join(''),
                  },
                ]),
              );
              continue;
            }
            if (!parts.slice(stepStart).some((part) => part.kind === 'text' && part.text.trim())) {
              status = 'failed';
              errorCode = 'model-empty-response';
            }
            break;
          }
          // 工具调用只能在有工具时产生；此守卫只为类型收窄，正常不可达。
          if (!stepTools) break;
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
          for (const entry of calls.values()) {
            if (controller.signal.aborted) break;
            // Earlier calls in this same response may have opened an interaction or advanced it.
            // Recheck before queuing side effects; an interactive move requires a fresh model step.
            const currentInteraction = await options.tools?.interactionPolicy?.(record);
            const outOfTurn = Boolean(
              currentInteraction &&
              (results.length > 0 || !currentInteraction.toolNames.includes(entry.record.name)),
            );
            trace('run.tool-dispatch', { executionId: entry.record.executionId, stepId });
            const updated = await dispatchTool({
              record: entry.record,
              input: entry.input,
              invalid:
                entry.invalid ||
                outOfTurn ||
                (entry.record.name === 'WaitAgents' && calls.size > 1),
              definition: stepTools.definitions.find(
                (definition) => definition.name === entry.record.name,
              )!,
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
                privateModel: createPrivateModel(
                  input.model,
                  controller.signal,
                  preferences?.timeoutMs,
                ),
                conversationMode: record.conversationMode ?? input.conversationMode ?? 'work',
                sessionId: record.sessionId,
                workspaceId: record.workspaceId ?? null,
                permissionMode: record.permissionMode ?? 'request',
                messageId: record.outputMessageId,
                stepId,
                ...(record.shellSnapshot ? { shellSnapshot: record.shellSnapshot } : {}),
              },
              store: stepTools.store,
              readConnectionWriteStatus: stepTools.readConnectionWriteStatus,
              workspaceRoot: input.workspaceRoot ?? '',
              signal: controller.signal,
              ...(stepTools?.acquireWrite
                ? {
                    acquireWrite: () =>
                      stepTools.acquireWrite!(record, entry.record, controller.signal),
                  }
                : {}),
              ...(stepTools?.authorize
                ? {
                    authorize: (
                      execution: ToolExecution,
                      signal: AbortSignal,
                      onPending: () => Promise<void>,
                    ) => stepTools.authorize!(record, execution, signal, onPending),
                  }
                : {}),
              publish(value) {
                trace('run.tool-state', {
                  executionId: value.executionId,
                  status: value.status,
                  errorCode: value.errorCode,
                  ...(value.errorMessage ? { errorMessage: value.errorMessage } : {}),
                });
                const { result, runId: _run, messageId: _message, ...view } = value;
                const summary = result ? summarizeToolResult(result) : undefined;
                entry.part.tool = {
                  ...view,
                  inputText: entry.part.text,
                  ...(summary ? { result: summary } : {}),
                };
                entry.record = value;
                notify({ ...identity, type: 'tool-updated', part: structuredClone(entry.part) });
              },
            });
            if (updated.status === 'succeeded' && updated.name === initialTool)
              initialTool = undefined;
            // A write with an unconfirmed outcome must not be replayed by this response
            // or by a subsequent model step. The persisted execution remains authoritative.
            if (updated.status === 'unknown') {
              status = 'failed';
              errorCode = 'tool-result-unknown';
              break;
            }
            if (updated.status === 'cancelled' || updated.status === 'queued') break;
            results.push({
              role: 'tool',
              content: [
                {
                  type: 'tool-result',
                  toolCallId: updated.callId,
                  toolName: updated.name,
                  output: updated.result
                    ? {
                        type: 'text',
                        value: JSON.stringify(
                          modelVisibleToolResult(updated.result, updated.executionId),
                        ),
                      }
                    : {
                        type: 'error-text',
                        value: knowledgeErrorReference(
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
          if (controller.signal.aborted || errorCode === 'tool-result-unknown') break;
          if (observedTokens !== undefined) observedTokens += estimateContextTokens(results);
          // Same response and result projection is used for budgeting and for the next request.
          messages.push(...responseForContext, ...results);
        }
      }
    } catch (error) {
      trace('run.catch', { error, boundaryError, persistFailed });
      status = 'failed';
      // 不把供应商异常正文、用户输入或凭据转成界面错误。
      if (error instanceof ToolStorageError || error instanceof ModelAttemptStorageError) {
        persistFailed = true;
        errorCode = 'conversation-storage-failed';
      } else
        errorCode =
          boundaryError ??
          (error instanceof FileReadError
            ? error.code
            : error instanceof Error && error.name === 'ContextHistoryTooLargeError'
              ? 'context-history-too-large'
              : error instanceof Error && error.name === 'ContextNoBoundaryError'
                ? 'context-no-compressible-history'
                : error instanceof Error && error.name === 'ContextOutputLimitError'
                  ? 'context-output-limit-too-large'
                  : error instanceof Error && error.name === 'ContextCompactionLimitError'
                    ? 'context-compaction-limit'
                    : error instanceof Error && error.name === 'ContextCompactionError'
                      ? 'context-compaction-failed'
                      : 'request-failed');
    } finally {
      try {
        await options.coordination?.finishing(record);
      } catch {
        persistFailed = true;
      }
      clearInterval(timer);
      await pendingWrite;
      for (const part of parts) if (part.state === 'streaming') flushTrailing(part);
      // 先确认最后收到的内容快照；终态事务失败时也能保留已接收的尾部。
      await persist();
      if (persistFailed) {
        status = 'failed';
        errorCode = 'conversation-storage-failed';
      } else if (
        controller.signal.aborted &&
        errorCode !== 'model-output-too-large' &&
        errorCode !== 'tool-input-too-large' &&
        errorCode !== 'tool-result-unknown'
      ) {
        status = 'cancelled';
        errorCode = undefined;
      }
      for (const part of parts)
        endPart(
          part,
          status === 'completed' ? 'complete' : status === 'cancelled' ? 'cancelled' : 'failed',
        );
      for (const part of parts)
        if (part.tool && ['input-streaming', 'queued', 'running'].includes(part.tool.status)) {
          const unknown = part.tool.status === 'running';
          part.tool = {
            ...part.tool,
            status: unknown ? 'unknown' : 'cancelled',
            errorCode: unknown ? 'tool-result-unknown' : 'read-cancelled',
            finishedAt: Date.now(),
          };
        }
      controller.abort();
      // 失败回执不能证明快照未提交；用更高版本收尾，兼容已写入但回执丢失。
      const finalRevision = Math.max(revision, attemptedRevision) + 1;
      trace('run.finishing', {
        status,
        errorCode,
        persistFailed,
        revision: finalRevision,
        parts: parts.map((part) => ({
          kind: part.kind,
          state: part.state,
          toolStatus: part.tool?.status,
        })),
      });
      try {
        const finished = await options.store.finishRun({
          runId: record.runId,
          revision: finalRevision,
          parts: structuredClone(parts),
          status,
          ...(errorCode === undefined ? {} : { errorCode }),
        });
        if (options.attempts && input.model.supportsRequestRetry) {
          const state = await options.attempts.getModelRetryState(record.runId);
          if (state) notify({ ...identity, type: 'model-request-updated', state });
        }
        trace('run.saved-terminal', { status: finished.status, errorCode: finished.errorCode });
        if (
          finished.status === 'completed' ||
          finished.status === 'cancelled' ||
          finished.status === 'failed'
        ) {
          // 收尾事务后核对工具事实，修正“结果已提交但回执丢失”的展示副本。
          for (const part of parts)
            if (part.tool && options.tools) {
              const executionId = part.tool.executionId;
              const saved = await confirmToolWrite(async () => {
                const value = await options.tools!.store.getToolExecution(executionId);
                if (!value) throw new ToolStorageError();
                return value;
              });
              const { result, runId: _run, messageId: _message, ...view } = saved;
              const summary = result ? summarizeToolResult(result) : undefined;
              part.tool = {
                ...view,
                inputText: part.text,
                ...(summary ? { result: summary } : {}),
              };
            }
          notify({
            type: 'run-finished',
            sessionId: record.sessionId,
            runId: record.runId,
            messageId: record.outputMessageId,
            status: finished.status,
            parts: structuredClone(parts),
            ...(finished.errorCode === null ? {} : { errorCode: finished.errorCode }),
          });
        } else notifyUnconfirmed();
      } catch (error) {
        trace('run.finish-storage-error', { error });
        notifyUnconfirmed();
      }
    }
  };

  const admit = async (input: StartRun): Promise<RunRecord> => {
    const preferences = await options.readModelPreferences?.();
    const requestedRunId = randomUUID();
    const record = await options.store.beginRun({
      ...(input.agentTaskId ? { agentTaskId: input.agentTaskId } : {}),
      ...(input.origin ? { origin: input.origin } : {}),
      ...(input.conversationMode ? { conversationMode: input.conversationMode } : {}),
      sessionId: input.sessionId,
      ...(input.characterId ? { characterId: input.characterId } : {}),
      requestKey: input.requestKey,
      content: input.content,
      modelRef: input.modelRef,
      ...(input.title ? { title: input.title } : {}),
      ...(input.workspaceRoot ? { workspaceRoot: input.workspaceRoot } : {}),
      ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
      ...(input.permissionMode ? { permissionMode: input.permissionMode } : {}),
      ...(input.reasoningLevel ? { reasoningLevel: input.reasoningLevel } : {}),
      ...(input.createSession ? { createSession: true } : {}),
      ...(input.shellSnapshot ? { shellSnapshot: input.shellSnapshot } : {}),
      ...(input.model.searchPlan ? { searchPlan: input.model.searchPlan } : {}),
      ...(input.source ? { source: input.source } : {}),
      ...(input.notificationExecutions
        ? { notificationExecutions: input.notificationExecutions }
        : {}),
      runId: requestedRunId,
      inputMessageId: randomUUID(),
      outputMessageId: randomUUID(),
      ...(unconfirmed ? { onlyExisting: true } : {}),
    });
    // 复用已有记录仅返回状态。尤其不能重放一个没有活跃句柄的遗留 running。
    if (record.runId !== requestedRunId || record.status !== 'running') return record;
    const controller = new AbortController();
    if (closed) controller.abort();
    const done = Promise.resolve()
      .then(() => execute(input, record, controller, preferences))
      .finally(async () => {
        try {
          await options.tools?.finished?.(record);
        } catch (error) {
          diagnose('plugin.finish-error', { error });
        }
        active.delete(record.runId);
        options.tools?.release?.(record.runId);
      });
    active.set(record.runId, { controller, done });
    return record;
  };

  return {
    start(input: StartRun): Promise<RunRecord> {
      if (closed) return Promise.reject(new HarnessError('harness-closed'));
      const request = admit(input);
      admissions.add(request);
      void request.then(
        () => admissions.delete(request),
        () => admissions.delete(request),
      );
      return request;
    },
    cancel(runId: string): boolean {
      diagnose('run.cancel-requested', { runId });
      const entry = active.get(runId);
      if (!entry) return false;
      entry.controller.abort();
      return true;
    },
    dispose(): Promise<void> {
      diagnose('run.shutdown', { activeRunIds: [...active.keys()] });
      if (disposal) return disposal;
      closed = true;
      for (const entry of active.values()) entry.controller.abort();
      disposal = (async () => {
        await Promise.allSettled([...admissions]);
        const entries = [...active.values()];
        for (const entry of entries) entry.controller.abort();
        await Promise.all(entries.map((entry) => entry.done));
        if (unconfirmed) throw new HarnessError('conversation-storage-failed');
      })();
      return disposal;
    },
  };
}

export type RunController = ReturnType<typeof createRunController>;
