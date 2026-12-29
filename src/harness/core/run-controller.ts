import {
  isTeamHostInput,
  isTeamOnboardingInput,
  isTeamLocalReadTool,
  isTeamWorkTool,
  teamCanCall,
  teamCanCallAfterRead,
  teamCanCallPlugin,
} from '../../shared/contracts/team-notice.ts';
import { isTeamWorkQuestion } from '../../shared/contracts/team-work.ts';
import { isTeamDirectSession } from '../../shared/contracts/team-direct.ts';
import { randomUUID } from 'node:crypto';
import type { ModelMessage } from 'ai';
import { isAgentTool } from '../../shared/contracts/subagents.ts';
import { isBudgetedContextTool } from '../../shared/knowledge-context-budget.ts';
import { isMemoryWriteTool } from '../../shared/contracts/tools/memory.ts';
import { modeAllowsTool } from '../../shared/conversation-modes.ts';
import type { ToolDefinition } from '../ports/tool.ts';
import type { ModelDriver, SkillPreloadPlan } from '../ports/model-driver.ts';
import type { RunRecord } from '../ports/run-store.ts';
import type { RunEvent } from '../ports/run-events.ts';
import { ToolStorageError } from '../tools/dispatcher.ts';
import { ModelAttemptStorageError } from './model-attempt-lifecycle.ts';
import { compactionThreshold, estimateContextTokens } from './context-usage.ts';
import { createRunOutput } from './run-output.ts';
import { createRunOutputPersistence } from './run-output-persistence.ts';
import {
  contextErrorCode,
  failedOutcome,
  runErrorCode,
  RunBoundaryError,
  type ExecutionOutcome,
} from './run-outcome.ts';
import { executeModelStep, projectInstructionsUserMessage } from './model-step.ts';
import { toolLoop } from './tool-loop.ts';
import { executeToolRound } from './tool-round.ts';
import {
  EMPTY_TOOL_RESULT_MODEL_BUDGET,
  type ToolResultModelBudget,
} from '../../shared/contracts/tools/model-view.ts';
import { finishRun } from './finish-run.ts';
import type {
  RunContextUnit,
  RunTrace,
  RunControllerOptions,
  StartExternalRun,
  StartRun,
} from './run-types.ts';
export type { StartRun } from './run-types.ts';

function skillPreloadTokens(plan: SkillPreloadPlan | undefined): number {
  if (!plan || (!plan.candidates.length && !plan.notices.length)) return 0;
  return estimateContextTokens([
    ...plan.candidates.map((candidate) => candidate.preview),
    ...plan.notices,
  ]);
}

export class HarnessError extends Error {
  readonly code: 'harness-closed' | 'conversation-storage-failed';
  constructor(code: 'harness-closed' | 'conversation-storage-failed') {
    super(code === 'harness-closed' ? '运行内核正在关闭' : '运行终态未能确认保存');
    this.code = code;
    this.name = 'HarnessError';
  }
}

export function createRunController(options: RunControllerOptions) {
  const active = new Map<string, { stop: () => void; done: Promise<void>; teamGroup: boolean }>();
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

  const createOutput = (record: RunRecord, abort: () => void) => {
    const identity = {
      sessionId: record.sessionId,
      runId: record.runId,
      messageId: record.outputMessageId,
    };
    const trace: RunTrace = (event, detail = {}) => diagnose(event, { ...identity, ...detail });
    const output = createRunOutput(identity, notify);
    const persistence = createRunOutputPersistence({
      runId: record.runId,
      store: options.store,
      output,
      abort,
      trace,
    });
    const notifyUnconfirmed = () => {
      unconfirmed = true;
      notify({
        ...identity,
        type: 'run-unconfirmed',
        errorCode: 'conversation-storage-failed',
        parts: output.snapshot(),
      });
    };
    return { identity, trace, output, persistence, notifyUnconfirmed };
  };

  const execute = async (
    input: StartRun,
    record: RunRecord,
    controller: AbortController,
    preferences?: import('../../shared/contracts/model-preferences.ts').ModelPreferences,
  ): Promise<void> => {
    const {
      tools: regularTools,
      coordination,
      prepareModelContext,
      onModelContextPrepared,
    } = input.teamGroupReply ? {} : options;
    let tools = regularTools;
    let outcome: ExecutionOutcome = failedOutcome('invalid-response');
    const { identity, trace, output, persistence, notifyUnconfirmed } = createOutput(record, () =>
      controller.abort(),
    );
    trace('run.start', { model: input.modelRef });

    try {
      await input.admitted?.(record, controller.signal);
      let computer: ToolDefinition[] | undefined;
      function refreshComputer() {
        if (computer) return;
        computer = tools?.computerDefinitions?.(record.runId);
        if (computer && tools) {
          tools = {
            store: tools.store,
            definitions: [
              ...computer,
              ...tools.definitions.filter((t) => t.name === 'Todo' || t.name === 'Ask'),
            ],
            ...(tools.authorize ? { authorize: tools.authorize } : {}),
            ...(tools.readToolEffectStatus
              ? { readToolEffectStatus: tools.readToolEffectStatus }
              : {}),
          };
        }
      }
      refreshComputer();
      await coordination?.started(record, controller.signal);
      if (controller.signal.aborted) {
        outcome = { status: 'cancelled' };
      } else {
        const groupPluginTools =
          input.teamGroupReply && input.allowGroupPlugins
            ? await options.groupPluginDefinitions?.(record)
            : undefined;
        const schedule = input.allowGroupSchedule ? options.groupScheduleTool : undefined;
        if (input.teamGroupReply && options.tools?.authorize) {
          const definitions = [
            ...(schedule?.name === 'GroupSchedule' ? [schedule] : []),
            ...(groupPluginTools ?? []),
          ];
          // Group runs cannot inherit ordinary tool, plugin, or private model hooks.
          if (definitions.length)
            tools = {
              definitions,
              store: options.tools.store,
              authorize: options.tools.authorize,
              ...(options.tools.readConnectionWriteStatus
                ? { readConnectionWriteStatus: options.tools.readConnectionWriteStatus }
                : {}),
            };
        }
        if (input.prepareModel)
          input = {
            ...input,
            model: await input.prepareModel(
              record.runId,
              record.searchPlan ?? undefined,
              0,
              groupPluginTools,
            ),
          };
        if (controller.signal.aborted) return;
        if (input.beforeReply) {
          const prepared = await input.beforeReply(record, {
            runId: record.runId,
            model: input.model,
            signal: controller.signal,
            reportContextCompaction: (state) =>
              notify({ ...identity, type: 'context-compaction-updated', state }),
            ...(preferences ? { preferences } : {}),
          });
          if (prepared.kind === 'cancelled') controller.abort();
          if (controller.signal.aborted) {
            outcome = { status: 'cancelled' };
            return;
          }
          if (prepared.kind === 'complete') {
            const part = output.startPart('text', 'local-completion');
            output.appendText(part, prepared.content);
            output.endPart(part, 'complete');
            outcome = { status: 'completed' };
            return;
          }
        }
        // 先取得同会话运行权，再读历史，避免读完历史后才抢占运行导致上下文陈旧。
        let history: readonly ModelMessage[];
        let projectInstructions: string | undefined;
        let inputContent: import('ai').UserModelMessage['content'] =
          input.modelContent ?? input.content;
        if (input.loadInputMessage) {
          try {
            inputContent = await input.loadInputMessage(record.inputMessageId, {
              runId: record.runId,
              model: input.model,
              signal: controller.signal,
            });
          } catch (error) {
            if (controller.signal.aborted) {
              outcome = { status: 'cancelled' };
              return;
            }
            trace('run.load-input-error', { error });
            outcome = failedOutcome('input-message-unavailable');
            return;
          }
        }
        const teamDirect = isTeamDirectSession(record.sessionId);
        const humanTexts = input.humanInput ? [input.content] : [];
        const prepareSkillContext = tools?.prepareSkillContext;
        const mayPreload = Boolean(
          prepareSkillContext &&
          !teamDirect &&
          input.workspaceRoot &&
          modeAllowsTool(record.conversationMode ?? input.conversationMode ?? 'work', 'Skill') &&
          (coordination?.permits(record, 'Skill') ?? true),
        );
        const prepareSkills = () =>
          humanTexts.length
            ? prepareSkillContext?.(record, { texts: humanTexts, signal: controller.signal })
            : undefined;
        const initialHumanTextCount = humanTexts.length;
        const initialSkills =
          mayPreload &&
          input.model.toolsSupported &&
          !input.requiredTool &&
          tools?.definitions.some((tool) => tool.name === 'Skill')
            ? await prepareSkills()
            : undefined;
        const initialSkillTokens = skillPreloadTokens(initialSkills);
        try {
          history = await input.loadHistory(record.inputMessageId, {
            inputContent,
            runId: record.runId,
            model: input.model,
            signal: controller.signal,
            reportContextCompaction: (state) =>
              notify({ ...identity, type: 'context-compaction-updated', state }),
            ...(initialSkillTokens ? { skillContextTokens: initialSkillTokens } : {}),
            ...(preferences ? { preferences } : {}),
          });
          projectInstructions = await input.getProjectInstructions?.();
        } catch (error) {
          if (controller.signal.aborted) {
            outcome = { status: 'cancelled' };
            return;
          }
          trace('run.load-history-error', { error });
          outcome = failedOutcome(contextErrorCode(error) ?? 'conversation-storage-failed');
          return;
        }
        if (controller.signal.aborted) return;
        const userMessage: Extract<ModelMessage, { role: 'user' }> & {
          [projectInstructionsUserMessage]?: true;
        } = { role: 'user', content: inputContent };
        if (projectInstructions) userMessage[projectInstructionsUserMessage] = true;
        const messages: ModelMessage[] = [...history, userMessage];
        let historyLength = history.length;
        let observedTokens: number | undefined;
        let observedSkillTokens = 0;
        let modelBudget: ToolResultModelBudget = EMPTY_TOOL_RESULT_MODEL_BUDGET;
        let runUnits: RunContextUnit[] = [];
        // 特性过滤跟随当前 Driver：轮中换模型后，工具与图片输入能力在下一个 step 重判。
        // WebSearch 的开关与本步 Driver 的搜索计划同源（运行记录的 searchPlan 取自首步
        // Driver），换模型后搜索方式跟随新连接，工具列表与系统提示词不会各说各话。
        const memoryWriteTool = await tools?.memoryWriteTool?.(record).catch((error) => {
          trace('run.memory-write-unavailable', { error });
          return null;
        });
        const allowsMemoryTool = (tool: ToolDefinition) =>
          !isMemoryWriteTool(tool.name) || tool.name === memoryWriteTool;
        const enabledToolsFor = async (
          driver: ModelDriver,
          imageTool: ToolDefinition | undefined,
          teamReadResult: boolean,
        ) => {
          if (!driver.toolsSupported || !tools) return undefined;
          if (computer) return tools;
          if (input.teamGroupReply) {
            const names = driver.groupToolNames;
            return names
              ? {
                  ...tools,
                  definitions: tools.definitions.filter(({ name }) => names.includes(name)),
                }
              : tools;
          }
          if (teamDirect) {
            const permitted = tools.definitions.filter(
              (tool) =>
                allowsMemoryTool(tool) &&
                teamCanCall(record.requestKey, record.inputMessageId, tool.name) &&
                !(
                  isTeamOnboardingInput(record.inputMessageId) &&
                  tool.name === 'Ask' &&
                  output.parts.some(
                    (part) => part.tool?.name === 'Ask' && part.tool.status === 'succeeded',
                  )
                ) &&
                (!teamReadResult || teamCanCallAfterRead(tool.name)) &&
                (tool.name !== 'ReadImage' || driver.imageInputSupported === true) &&
                (tool.name !== 'WebSearch' || driver.searchPlan?.mode === 'external') &&
                (tool.name !== 'TeamWorkDispatch' || input.teamWorkSelection),
            );
            const skill = permitted.some((tool) => tool.name === 'Skill')
              ? await tools.teamSkillDefinition?.(record)
              : undefined;
            const { teamWorkAskDefinition, teamReadDefinitions } = tools;
            return {
              ...tools,
              definitions: [
                ...permitted
                  .map((tool) => {
                    if (tool.name === 'Ask' && isTeamWorkQuestion(record.inputMessageId))
                      return teamWorkAskDefinition ?? tool;
                    if (tool.name === 'Skill') return skill;
                    if (isTeamLocalReadTool(tool.name)) return teamReadDefinitions?.[tool.name];
                    return tool;
                  })
                  .filter((tool): tool is ToolDefinition => tool !== undefined),
                ...(teamCanCallPlugin(record.requestKey, record.inputMessageId, !teamReadResult)
                  ? ((await tools.dynamicDefinitions?.(record)) ?? []).filter(
                      (tool) => !teamReadResult || teamCanCallAfterRead(tool.name),
                    )
                  : []),
              ],
            };
          }
          return {
            ...tools,
            definitions: [
              ...[...tools.definitions, ...(imageTool ? [imageTool] : [])].filter(
                (tool) =>
                  allowsMemoryTool(tool) &&
                  tool.name !== 'TeamMessage' &&
                  !isTeamWorkTool(tool.name) &&
                  (Boolean(input.workspaceRoot) ||
                    tool.name === 'GenerateImage' ||
                    isMemoryWriteTool(tool.name) ||
                    isBudgetedContextTool(tool.name)) &&
                  (coordination?.permits(record, tool.name) ?? !isAgentTool(tool.name)) &&
                  modeAllowsTool(
                    record.conversationMode ?? input.conversationMode ?? 'work',
                    tool.name,
                  ) &&
                  (tool.name !== 'WebSearch' || driver.searchPlan?.mode === 'external') &&
                  (tool.name !== 'ReadImage' || driver.imageInputSupported === true),
              ),
              ...(input.workspaceRoot
                ? ((await tools.dynamicDefinitions?.(record)) ?? [])
                : []
              ).filter((tool) => coordination?.permits(record, tool.name) ?? true),
            ],
          };
        };

        let callCount = 0;
        let initialTool = input.requiredTool;
        let policyRevision: string | undefined;
        let consecutiveMissingToolCalls = 0;
        // 不按固定次数截断；无工具调用时自然完成，取消与失败沿各自路径结束。
        for (const { stepOrdinal, continueWith } of toolLoop(messages, controller.signal)) {
          // 轮中切换在 step 边界生效：重解析只发生在下一次模型调用前，进行中的调用不受影响。
          if (stepOrdinal > 0 && input.prepareModel) {
            input = {
              ...input,
              model: await input.prepareModel(
                record.runId,
                record.searchPlan ?? undefined,
                stepOrdinal,
                groupPluginTools,
              ),
            };

            trace('run.step-model', {
              stepOrdinal,
              tools: input.model.toolsSupported,
              images: input.model.imageInputSupported === true,
            });
          }
          if (controller.signal.aborted) break;
          const stepId = randomUUID();
          let stepStartIndex = messages.length;
          const observations =
            (await coordination?.beforeStep(
              record,
              stepId,
              output.parts.length,
              mayPreload ? (texts) => humanTexts.push(...texts) : undefined,
            )) ?? [];
          messages.push(...observations);
          if (tools?.projectMessages) {
            const before = estimateContextTokens(messages);
            const beforeLength = messages.length;
            const projected = await tools.projectMessages(record, messages);
            messages.splice(0, messages.length, ...projected);
            const delta = messages.length - beforeLength;
            if (delta !== 0) {
              for (const unit of runUnits) {
                unit.start += delta;
                unit.end += delta;
                for (const tool of unit.tools) tool.messageIndex += delta;
              }
              stepStartIndex += delta;
            }
            if (observedTokens !== undefined)
              observedTokens = Math.max(
                0,
                observedTokens - Math.max(0, before - estimateContextTokens(messages)),
              );
          }
          const compactHistoryForStep = async (skillContextTokens: number) => {
            const contextWindow = input.model.contextWindow;
            if (!contextWindow || (stepOrdinal === 0 && skillContextTokens <= initialSkillTokens))
              return;
            const estimatedTokens = Math.max(
              Math.max(0, (observedTokens ?? 0) - observedSkillTokens),
              estimateContextTokens(messages),
            );
            if (
              estimatedTokens + skillContextTokens <
              compactionThreshold(
                contextWindow,
                preferences?.contextCompactThresholdPercent ?? 80,
                input.model.contextOutputReserve ?? input.model.maxOutputTokens,
              )
            )
              return;
            const nextHistory = await input.loadHistory(record.inputMessageId, {
              runId: record.runId,
              model: input.model,
              signal: controller.signal,
              observedTokens: estimatedTokens,
              reportContextCompaction: (state) =>
                notify({ ...identity, type: 'context-compaction-updated', state }),
              additionalTokens: estimateContextTokens(messages.slice(historyLength)),
              ...(skillContextTokens ? { skillContextTokens } : {}),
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
          };
          if (!mayPreload && !input.maintainContext) await compactHistoryForStep(0);
          refreshComputer();
          const offer = tools?.computerOffer?.(record.runId);
          let enabledTools = await enabledToolsFor(
            input.model,
            input.model.toolsSupported && !teamDirect
              ? await tools?.imageGenerationDefinition?.(record.runId)
              : undefined,
            teamDirect && Boolean(await tools?.teamReadResult?.(record)),
          );
          if (offer && enabledTools)
            enabledTools = {
              ...enabledTools,
              definitions: [offer.definition, ...enabledTools.definitions],
            };
          const interaction =
            (offer?.required
              ? {
                  revision: 'computer-request',
                  toolNames: ['ComputerControl' as const],
                  required: true,
                  instruction:
                    '用户要求电脑控制，立即单独调用 ComputerControl，action 为 request。不得调用命令代替。',
                }
              : null) ??
            (await tools?.interactionPolicy?.(record)) ??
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
              throw new RunBoundaryError('plugin-tool-required');
            }
          }
          // 闭包里不能安全收窄可变的 enabledTools，先固定为本步快照。
          const stepTools = enabledTools;
          const skillPreload =
            mayPreload && stepTools?.definitions.some((tool) => tool.name === 'Skill')
              ? stepOrdinal === 0 && humanTexts.length === initialHumanTextCount && initialSkills
                ? initialSkills
                : await prepareSkills()
              : undefined;
          const skillContextTokens = mayPreload ? skillPreloadTokens(skillPreload) : 0;
          if (mayPreload && !input.maintainContext) await compactHistoryForStep(skillContextTokens);
          let currentStepStart = stepStartIndex;
          if (input.maintainContext) {
            const currentStepMessages = messages.length - currentStepStart;
            const maintained = await input.maintainContext({
              runId: record.runId,
              sessionId: record.sessionId,
              inputMessageId: record.inputMessageId,
              model: input.model,
              signal: controller.signal,
              messages,
              historyLength,
              inputContent,
              units: runUnits,
              ...(observedTokens === undefined ? {} : { observedTokens }),
              observedSkillTokens,
              skillContextTokens,
              ...(preferences ? { preferences } : {}),
              modelBudget,
              reportContextCompaction: (state) =>
                notify({ ...identity, type: 'context-compaction-updated', state }),
            });
            if (maintained) {
              messages.splice(0, messages.length, ...maintained.messages);
              historyLength = maintained.historyLength;
              runUnits = [...maintained.units];
              observedTokens = maintained.observedTokens;
              modelBudget = maintained.modelBudget;
              currentStepStart = messages.length - currentStepMessages;
            }
          }
          const humanPrompt = mayPreload ? humanTexts.at(-1) : undefined;
          const step = await executeModelStep({
            input: { model: input.model, workspaceRoot: input.workspaceRoot },
            record,
            stepId,
            stepOrdinal,
            stepTools,
            options: {
              ...(prepareModelContext ? { prepareModelContext } : {}),
              ...(onModelContextPrepared ? { onModelContextPrepared } : {}),
              ...(options.attempts ? { attempts: options.attempts } : {}),
              ...(options.retryPolicy ? { retryPolicy: options.retryPolicy } : {}),
              tools,
            },
            messages,
            ...(humanPrompt === undefined ? {} : { humanPrompt }),
            ...(skillPreload ? { skillPreload } : {}),
            ...(projectInstructions ? { projectInstructions } : {}),
            modelContext: async () => [
              ...((await (teamDirect ? tools : stepTools)?.modelContext?.(
                record,
                stepTools?.definitions ?? [],
              )) ?? []),
              ...((await coordination?.context?.(record)) ?? []),
            ],
            ...(coordination?.requestStarting
              ? { beforeRequest: () => coordination.requestStarting!(record, stepId) }
              : {}),
            interaction,
            consecutiveMissingToolCalls,
            observedTokens,
            callCount,
            preferences,
            controller,
            output,
            persistence,
            notify,
            trace,
          });
          observedTokens = step.observedTokens;
          observedSkillTokens = step.skillPreloadTokens;
          callCount = step.callCount;
          if (step.outcome.status !== 'completed') {
            outcome = step.outcome;
            break;
          }
          if (controller.signal.aborted) break;
          await coordination?.afterStep(record, stepId);
          if (interaction?.required)
            consecutiveMissingToolCalls = step.calls.size ? 0 : consecutiveMissingToolCalls + 1;
          if (!step.calls.size) {
            const latest = await tools?.interactionPolicy?.(record);
            const response = () =>
              step.responseMessages ?? [
                {
                  role: 'assistant' as const,
                  content: output.parts
                    .slice(step.stepStart)
                    .filter((part) => part.kind === 'text')
                    .map((part) => part.text)
                    .join(''),
                },
              ];
            if (interaction?.required || (latest && latest.revision !== interaction?.revision)) {
              continueWith(response());
              continue;
            }
            if (await coordination?.beforeComplete(record, controller.signal)) {
              continueWith(response());
              continue;
            }
            outcome = output.parts
              .slice(step.stepStart)
              .some((part) => part.kind === 'text' && part.text.trim())
              ? { status: 'completed' }
              : failedOutcome('model-empty-response');
            break;
          }
          if (!stepTools) break;
          const round = await executeToolRound({
            input,
            record,
            stepId,
            stepTools,
            step,
            initialTool,
            preferences,
            controller,
            output,
            trace,
            modelBudget,
          });
          modelBudget = round.modelBudget;
          initialTool = round.initialTool;
          if (round.unknown) {
            outcome = failedOutcome('tool-result-unknown');
            break;
          }
          if (controller.signal.aborted) break;
          if (observedTokens !== undefined) observedTokens += estimateContextTokens(round.results);
          const resultsStart = continueWith(round.responseForContext, round.results);
          // 检查点边界覆盖本步全部持久分块（含工具调用之后的文本、推理或搜索分块）。
          const throughPartOrdinal = output.parts
            .slice(step.stepStart)
            .reduce((max, part) => Math.max(max, part.ordinal), -1);
          if (throughPartOrdinal >= 0 && round.resultRefs.length) {
            runUnits.push({
              stepId,
              start: currentStepStart,
              end: messages.length,
              throughPartOrdinal,
              tools: round.resultRefs.map((ref) => ({
                messageIndex: resultsStart + ref.index,
                executionId: ref.executionId,
                toolName: ref.toolName,
                callId: ref.callId,
              })),
            });
          }
        }
      }
    } catch (error) {
      trace('run.catch', {
        error,
        boundaryError: output.boundaryError,
        persistFailed: persistence.failed,
      });
      if (error instanceof ToolStorageError || error instanceof ModelAttemptStorageError)
        persistence.markFailed();
      outcome = failedOutcome(runErrorCode(error, output.boundaryError));
    } finally {
      await finishRun({
        candidate: outcome,
        record,
        controller,
        output,
        persistence,
        options: {
          store: options.store,
          ...(options.attempts ? { attempts: options.attempts } : {}),
          ...(coordination ? { coordination } : {}),
          tools,
        },
        supportsRequestRetry: input.model.supportsRequestRetry,
        notify,
        trace,
        notifyUnconfirmed,
      });
    }
  };

  const admit = async (input: StartRun): Promise<RunRecord> => {
    const preferences = await options.readModelPreferences?.();
    const requestedRunId = randomUUID();
    const record = await options.store.beginRun({
      ...(input.conversationCommand ? { conversationCommand: input.conversationCommand } : {}),
      ...(input.teamGroupReply ? { teamGroupReply: input.teamGroupReply } : {}),
      ...(input.teamWorkSelection ? { teamWorkSelection: input.teamWorkSelection } : {}),
      ...(input.teamWorkTaskId ? { teamWorkTaskId: input.teamWorkTaskId } : {}),
      ...(input.externalAuthorizationId
        ? { externalAuthorizationId: input.externalAuthorizationId }
        : {}),
      ...(input.agentTaskId ? { agentTaskId: input.agentTaskId } : {}),
      ...(input.origin ? { origin: input.origin } : {}),
      ...(input.queuedInput ? { queuedInput: input.queuedInput } : {}),
      ...(input.queueGate ? { queueGate: true as const } : {}),
      ...(input.conversationMode ? { conversationMode: input.conversationMode } : {}),
      sessionId: input.sessionId,
      ...(input.characterId ? { characterId: input.characterId } : {}),
      requestKey: input.requestKey,
      content: input.content,
      ...(input.inputContext ? { inputContext: input.inputContext } : {}),
      ...(input.attachments ? { attachments: input.attachments } : {}),
      modelRef: input.modelRef,
      ...(input.title ? { title: input.title } : {}),
      ...(input.workspaceRoot ? { workspaceRoot: input.workspaceRoot } : {}),
      ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
      ...(input.projectRevision === undefined ? {} : { projectRevision: input.projectRevision }),
      ...(input.selectedProjectRevision === undefined
        ? {}
        : { selectedProjectRevision: input.selectedProjectRevision }),
      ...(input.pinnedProject ? { pinnedProject: true as const } : {}),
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
      inputMessageId:
        input.queuedInput &&
        isTeamDirectSession(input.sessionId) &&
        isTeamHostInput(input.queuedInput.inputId)
          ? input.queuedInput.inputId
          : randomUUID(),
      outputMessageId: randomUUID(),
      ...(unconfirmed ? { onlyExisting: true } : {}),
    });
    // 复用已有记录仅返回状态。尤其不能重放一个没有活跃句柄的遗留 running。
    if (record.runId !== requestedRunId || record.status !== 'running') return record;
    const controller = new AbortController();
    if (closed) controller.abort();
    const tools = input.teamGroupReply ? undefined : options.tools;
    const done = Promise.resolve()
      .then(() => execute(input, record, controller, preferences))
      .finally(async () => {
        try {
          if (input.teamGroupReply && input.allowGroupPlugins)
            await options.finishGroupPlugins?.(record);
          else await tools?.finished?.(record);
        } catch (error) {
          diagnose('plugin.finish-error', { error });
        }
        active.delete(record.runId);
        tools?.release?.(record.runId);
      });
    active.set(record.runId, {
      stop: () => controller.abort(),
      done,
      teamGroup: Boolean(input.teamGroupReply),
    });
    return record;
  };

  const admitExternal = async (input: StartExternalRun): Promise<RunRecord> => {
    const requestedRunId = randomUUID();
    const { workspaceId, workspaceRoot, projectRevision } = input.externalWorkBinding;
    const record = await options.store.beginRun({
      runId: requestedRunId,
      inputMessageId: randomUUID(),
      outputMessageId: randomUUID(),
      sessionId: input.sessionId,
      requestKey: input.requestKey,
      content: input.content,
      conversationMode: 'work',
      permissionMode: 'full',
      workspaceId,
      workspaceRoot,
      projectRevision,
      externalWorkBinding: input.externalWorkBinding,
      ...(input.title ? { title: input.title } : {}),
      ...(input.teamWorkTaskId ? { teamWorkTaskId: input.teamWorkTaskId } : {}),
      ...(input.externalAuthorizationId
        ? { externalAuthorizationId: input.externalAuthorizationId }
        : {}),
      ...(input.createSession ? { createSession: true, pinnedProject: true } : { queueGate: true }),
      ...(unconfirmed ? { onlyExisting: true } : {}),
    });
    if (record.runId !== requestedRunId || record.status !== 'running') return record;

    const controller = new AbortController();
    const stopPending = new AbortController();
    const integrityLost = new AbortController();
    let storageUnknown = false;
    const { output, persistence, trace, notifyUnconfirmed } = createOutput(record, () => {
      storageUnconfirmed();
    });
    function storageUnconfirmed() {
      if (storageUnknown) return;
      storageUnknown = true;
      stopPending.abort();
      integrityLost.abort();
      controller.abort('external-storage-unconfirmed');
      persistence.markFailed();
      notifyUnconfirmed();
    }
    let stopWrite: Promise<void> | undefined;
    function stop() {
      if (stopWrite || storageUnknown) return;
      stopPending.abort();
      stopWrite = Promise.resolve()
        .then(() => input.requestStop(record.runId))
        .then((result) => {
          if (result === 'stop') controller.abort('external-stop');
        }, storageUnconfirmed);
    }
    let part: ReturnType<typeof output.startPart> | undefined;
    function append(kind: 'text' | 'reasoning', text: string) {
      if (controller.signal.aborted || !text) return;
      if (part?.kind !== kind) {
        if (part) {
          output.flushTrailing(part);
          output.endPart(part, 'complete');
        }
        part = output.startPart(kind, randomUUID());
      }
      if (!output.appendDelta(part, text)) throw new RunBoundaryError('model-output-too-large');
    }
    const run = async () => {
      let candidate: ExecutionOutcome;
      try {
        await stopWrite;
        candidate = controller.signal.aborted
          ? { status: 'cancelled' }
          : await input.execute({
              run: record,
              content: input.content,
              signal: controller.signal,
              stopPending: stopPending.signal,
              integrityLost: integrityLost.signal,
              appendText: (text) => append('text', text),
              appendReasoning: (text) => append('reasoning', text),
              storageUnconfirmed,
            });
      } catch (error) {
        candidate = failedOutcome(runErrorCode(error, output.boundaryError));
      }
      await stopWrite;
      if (storageUnknown) {
        persistence.stop();
        await persistence.wait();
        return;
      }
      await finishRun({
        candidate,
        record,
        controller,
        output,
        persistence,
        options: { store: options.store },
        supportsRequestRetry: false,
        useSignalForOutcome: false,
        notify,
        trace,
        notifyUnconfirmed,
      });
    };
    const done = Promise.resolve()
      .then(run)
      .finally(() => {
        active.delete(record.runId);
      });
    active.set(record.runId, { stop, done, teamGroup: false });
    if (closed) stop();
    return record;
  };

  function startAdmission(run: () => Promise<RunRecord>): Promise<RunRecord> {
    if (closed) return Promise.reject(new HarnessError('harness-closed'));
    const request = run();
    admissions.add(request);
    void request.then(
      () => admissions.delete(request),
      () => admissions.delete(request),
    );
    return request;
  }

  return {
    start: (input: StartRun) => startAdmission(() => admit(input)),
    startExternal: (input: StartExternalRun) => startAdmission(() => admitExternal(input)),
    cancel(runId: string, policy?: { excludeTeamGroup: true }): boolean {
      diagnose('run.cancel-requested', { runId });
      const entry = active.get(runId);
      if (!entry || (policy?.excludeTeamGroup && entry.teamGroup)) return false;
      entry.stop();
      return true;
    },
    dispose(): Promise<void> {
      diagnose('run.shutdown', { activeRunIds: [...active.keys()] });
      if (disposal) return disposal;
      closed = true;
      for (const entry of active.values()) entry.stop();
      disposal = (async () => {
        await Promise.allSettled([...admissions]);
        const entries = [...active.values()];
        for (const entry of entries) entry.stop();
        await Promise.all(entries.map((entry) => entry.done));
        if (unconfirmed) throw new HarnessError('conversation-storage-failed');
      })();
      return disposal;
    },
  };
}

export type RunController = ReturnType<typeof createRunController>;
