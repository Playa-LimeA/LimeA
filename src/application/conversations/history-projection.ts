import { modelInputContent } from './message-input-context.ts';
import { userModelContent } from './user-model-content.ts';
import type { ModelMessage } from 'ai';
import type { HistoricalRunObservation } from '../../harness/ports/run-coordination.ts';
import type { ChatMessage } from '../../shared/contracts/chat.ts';
import { isTeamDirectSession } from '../../shared/contracts/team-direct.ts';
import { teamSkillReceipt } from '../../shared/contracts/team-skills.ts';
import { isTeamLocalReadTool } from '../../shared/contracts/team-notice.ts';
import { teamReadReceipt } from '../../shared/contracts/team-read.ts';
import {
  EMPTY_TOOL_RESULT_MODEL_BUDGET,
  reduceToolResultModelView,
  type ToolResultModelBudget,
} from '../../shared/contracts/tools/model-view.ts';
import { nativeSearchPartSchema } from '../../shared/contracts/tools/web-search.ts';
import { knowledgeErrorReference } from '../../shared/contracts/tools/knowledge.ts';
import type { ConversationStore } from '../ports/conversation-store.ts';
import type { ImageOutputStore } from '../ports/image-generation-store.ts';
import { ChatServiceError } from './errors.ts';
import { historicalToolObservation, unfinishedTextObservation } from './history-observations.ts';
import { stepCheckpointMessage } from './step-checkpoint.ts';

export interface HistoryProjectionOptions {
  runtimeHistory?: (runId: string) => Promise<HistoricalRunObservation[]>;
  projectToolHistory?: (
    runId: string,
    messages: readonly ModelMessage[],
  ) => Promise<readonly ModelMessage[]>;
}

export interface HistoryGroup extends Pick<ChatMessage, 'sequence' | 'role' | 'status' | 'runId'> {
  messages: ModelMessage[];
  bytes: number;
  toolEntries?: Array<{
    executionId: string;
    toolName: string;
    rawResult: unknown;
    pruned: boolean;
    teamReceipt: boolean;
  }>;
}
type ProjectionStore = Pick<ConversationStore, 'getToolExecution' | 'getQuestion'> &
  Partial<
    Pick<ConversationStore, 'listMessageAttachments'> &
      Pick<ImageOutputStore, 'readImageOutput'> &
      Pick<ConversationStore, 'listToolResultPrunes' | 'getRunStepCheckpoint'>
  >;

type ToolRecord = NonNullable<Awaited<ReturnType<ProjectionStore['getToolExecution']>>>;
interface LoadedTool {
  record: ToolRecord;
  observation: ModelMessage | null;
  fragment: string;
  pruned: boolean;
}

async function loadTool(
  store: ProjectionStore,
  message: ChatMessage,
  executionId: string,
  fragment: string,
  pruneSet: ReadonlySet<string>,
): Promise<LoadedTool> {
  const record = await store.getToolExecution(executionId);
  if (!record) throw new ChatServiceError('tool-record-missing', '历史工具执行记录不存在');
  // Preserve the execution receipt. Only its model projection follows a confirmed local save.
  let projected = record;
  if (
    record.status === 'succeeded' &&
    record.result?.type === 'generated-image' &&
    record.result.output &&
    record.result.output.status !== 'saved'
  ) {
    const output = await store
      .readImageOutput?.({
        executionId,
        sessionId: message.sessionId,
        messageId: message.messageId,
      })
      .catch(() => null);
    if (output?.status === 'saved') {
      projected = {
        ...record,
        result: {
          ...record.result,
          output: { path: output.target.path, status: 'saved' },
        },
      };
    }
  }
  return {
    record: projected,
    observation: await historicalToolObservation(store, record, fragment),
    fragment,
    pruned: pruneSet.has(executionId),
  };
}

const terminal = (tool: LoadedTool) => ['succeeded', 'failed'].includes(tool.record.status);

function toolCall({ record, fragment }: LoadedTool) {
  let input: unknown = record.input;
  if (!input) {
    try {
      input = JSON.parse(fragment);
    } catch {
      input = {};
    }
  }
  return { type: 'tool-call' as const, toolCallId: record.callId, toolName: record.name, input };
}

function toolResult(
  { record, pruned }: LoadedTool,
  teamDirect: boolean,
  budget: ToolResultModelBudget,
): { message: ModelMessage; budget: ToolResultModelBudget } {
  if (!record.result) {
    return {
      message: {
        role: 'tool',
        content: [
          {
            type: 'tool-result',
            toolCallId: record.callId,
            toolName: record.name,
            output: {
              type: 'error-text',
              value: knowledgeErrorReference(
                record.name,
                record.errorMessage
                  ? `${record.errorCode}: ${record.errorMessage}`
                  : (record.errorCode ?? 'read-io-failed'),
                record.executionId,
              ),
            },
          },
        ],
      },
      budget,
    };
  }
  const projected = reduceToolResultModelView({
    toolName: record.name,
    rawResult: record.result,
    executionId: record.executionId,
    budget,
    pruned,
  });
  const value =
    teamDirect && record.result.type === 'skill'
      ? JSON.stringify(teamSkillReceipt(record.result.name))
      : teamDirect && isTeamLocalReadTool(record.name)
        ? JSON.stringify(teamReadReceipt)
        : projected.output;
  return {
    message: {
      role: 'tool',
      content: [
        {
          type: 'tool-result',
          toolCallId: record.callId,
          toolName: record.name,
          output: { type: 'text', value },
        },
      ],
    },
    budget: projected.budget,
  };
}

function appendTool(
  group: ModelMessage[],
  tool: LoadedTool,
  text: string,
  teamDirect: boolean,
  budget: ToolResultModelBudget,
): ToolResultModelBudget {
  if (!terminal(tool)) {
    if (text) group.push({ role: 'assistant', content: text });
    if (tool.observation) group.push(tool.observation);
    return budget;
  }
  group.push({
    role: 'assistant',
    content: [...(text ? [{ type: 'text' as const, text }] : []), toolCall(tool)],
  });
  const result = toolResult(tool, teamDirect, budget);
  group.push(result.message);
  if (tool.observation) group.push(tool.observation);
  return result.budget;
}

/**
 * 同一模型步骤连续的工具分块（其间只有已完成文本）。轮内续传把这些调用放在同一条助手消息里，
 * 历史按同样形态还原，跨轮前缀才一致。最后一个调用之后的文本不并入，见 docs/conversation/history-shape-design.md。
 */
function stepToolSpan(parts: ChatMessage['parts'], from: number): number[] {
  const stepId = parts[from]!.tool!.stepId;
  const tools = [from];
  for (let index = from + 1; index < parts.length; index++) {
    const part = parts[index]!;
    if (part.recoveryExcluded || part.kind === 'reasoning' || part.kind === 'search') continue;
    if (part.kind === 'text' && part.state === 'complete') continue;
    if (part.kind === 'tool' && part.tool?.stepId === stepId) {
      tools.push(index);
      continue;
    }
    break;
  }
  return tools;
}

async function restoreMessage(
  message: ChatMessage,
  observations: HistoricalRunObservation[],
  store: ProjectionStore,
  context: {
    pruneSet: ReadonlySet<string>;
    checkpoint: { throughPartOrdinal: number; summary: string } | null;
  },
) {
  const { pruneSet, checkpoint } = context;
  const group: ModelMessage[] = [];
  const toolEntries: NonNullable<HistoryGroup['toolEntries']> = [];
  const recordToolEntry = (tool: LoadedTool, teamDirect: boolean) => {
    if (!tool.record.result) return;
    toolEntries.push({
      executionId: tool.record.executionId,
      toolName: tool.record.name,
      rawResult: tool.record.result,
      pruned: tool.pruned,
      teamReceipt:
        teamDirect &&
        (tool.record.result.type === 'skill' || isTeamLocalReadTool(tool.record.name)),
    });
  };
  const cutoff = message.role === 'assistant' ? checkpoint?.throughPartOrdinal : undefined;
  if (cutoff !== undefined && checkpoint) group.push(stepCheckpointMessage(checkpoint.summary));
  let skippedObservations = 0;
  if (cutoff !== undefined) {
    while (
      skippedObservations < observations.length &&
      (observations[skippedObservations]!.beforePartOrdinal ?? Infinity) <= cutoff
    )
      skippedObservations++;
    observations = observations.slice(skippedObservations);
  }
  if (message.role === 'user' || !message.parts.length) {
    group.push(...observations.filter((o) => o.beforePartOrdinal === 0).map((o) => o.message));
    if (message.role === 'user' && message.attachments?.length) {
      if (!store.listMessageAttachments)
        throw new ChatServiceError('attachment-unavailable', '附件存储未准备');
      group.push({
        role: 'user',
        content: userModelContent(
          message.content,
          message.inputContext,
          await store.listMessageAttachments(message.messageId),
        ),
      });
    } else if (message.content) {
      group.push({
        role: message.role,
        content:
          message.role === 'user'
            ? modelInputContent(message.content, message.inputContext)
            : message.content,
      });
      if (message.role === 'assistant' && message.status !== 'complete')
        group.push(unfinishedTextObservation(message.status));
    }
    group.push(...observations.filter((o) => o.beforePartOrdinal !== 0).map((o) => o.message));
    return { group, toolEntries };
  }
  const parts = message.parts;
  const teamDirect = isTeamDirectSession(message.sessionId);
  let modelBudget: ToolResultModelBudget = EMPTY_TOOL_RESULT_MODEL_BUDGET;
  let text = '';
  let observationIndex = 0;
  // 已判定逐个还原的分组跳过重判，避免从组内第二个调用起又被当作新组。
  let singleUntil = -1;
  for (let index = 0; index < parts.length; index++) {
    const part = parts[index]!;
    if (part.recoveryExcluded) continue;
    if (cutoff !== undefined && part.ordinal <= cutoff) continue;
    while (
      observationIndex < observations.length &&
      (observations[observationIndex]!.beforePartOrdinal ?? Infinity) <= part.ordinal
    ) {
      if (text) {
        group.push({ role: 'assistant', content: text });
        text = '';
      }
      group.push(observations[observationIndex++]!.message);
    }
    if (part.kind === 'text') {
      if (part.state !== 'complete' && part.text) {
        if (text) group.push({ role: 'assistant', content: text });
        text = '';
        group.push({ role: 'assistant', content: part.text });
        group.push(unfinishedTextObservation(part.state));
      } else text += part.text;
    }
    if (part.kind !== 'tool' || !part.tool) continue;
    const span = index > singleUntil ? stepToolSpan(parts, index) : [index];
    if (span.length > 1) {
      const last = parts[span.at(-1)!]!.ordinal;
      const interrupted = observations
        .slice(observationIndex)
        .some((o) => (o.beforePartOrdinal ?? Infinity) <= last);
      const tools = interrupted
        ? []
        : await Promise.all(
            span.map((at) =>
              loadTool(store, message, parts[at]!.tool!.executionId, parts[at]!.text, pruneSet),
            ),
          );
      // 有未正常结束的工具、工具自身的历史观察或插入组内的运行时观察时，整组保持逐个还原。
      if (tools.length && tools.every((tool) => terminal(tool) && !tool.observation)) {
        const content: Exclude<Extract<ModelMessage, { role: 'assistant' }>['content'], string> =
          [];
        for (let at = index, next = 0; at <= span.at(-1)!; at++) {
          const current = parts[at]!;
          if (current.recoveryExcluded) continue;
          if (current.kind === 'text') text += current.text;
          if (current.kind !== 'tool') continue;
          if (text) content.push({ type: 'text', text });
          text = '';
          content.push(toolCall(tools[next++]!));
        }
        group.push({ role: 'assistant', content });
        for (const tool of tools) {
          recordToolEntry(tool, teamDirect);
          const result = toolResult(tool, teamDirect, modelBudget);
          group.push(result.message);
          modelBudget = result.budget;
        }
        index = span.at(-1)!;
        continue;
      }
      singleUntil = span.at(-1)!;
    }
    const loaded = await loadTool(store, message, part.tool.executionId, part.text, pruneSet);
    recordToolEntry(loaded, teamDirect);
    modelBudget = appendTool(group, loaded, text, teamDirect, modelBudget);
    text = '';
  }
  if (text) group.push({ role: 'assistant', content: text });
  group.push(...observations.slice(observationIndex).map((o) => o.message));
  return { group, toolEntries };
}

function appendSearchSources(group: ModelMessage[], message: ChatMessage, cutoff?: number) {
  const sources = new Map<string, { title: string; url: string }>();
  for (const part of message.parts) {
    if (cutoff !== undefined && part.ordinal <= cutoff) continue;
    if (part.kind !== 'search' || sources.size >= 10) continue;
    try {
      const { observation } = nativeSearchPartSchema.parse(JSON.parse(part.text));
      if (observation.type === 'source')
        sources.set(observation.url, { title: observation.title, url: observation.url });
    } catch {
      /* 历史来源元数据不能阻断普通对话。 */
    }
  }
  const selected = [...sources.values()];
  while (
    selected.length &&
    Buffer.byteLength(JSON.stringify({ web_search_sources: selected })) > 8192
  )
    selected.pop();
  if (selected.length) {
    const metadata = JSON.stringify({ web_search_sources: selected });
    const previous = group.at(-1);
    if (previous?.role === 'assistant' && typeof previous.content === 'string')
      previous.content += `\n\n${metadata}`;
    else group.push({ role: 'assistant', content: metadata });
  }
}

export function createHistoryProjector(
  options: HistoryProjectionOptions & { conversations: ProjectionStore },
  runId: string,
) {
  const runtimeHistory = new Map<string, HistoricalRunObservation[]>();
  const pruneSets = new Map<string, Promise<ReadonlySet<string>>>();
  const prunesFor = (sessionId: string): Promise<ReadonlySet<string>> => {
    let pending = pruneSets.get(sessionId);
    if (!pending) {
      pending = options.conversations.listToolResultPrunes
        ? Promise.resolve(options.conversations.listToolResultPrunes(sessionId)).then(
            (ids) => new Set(ids),
          )
        : Promise.resolve(new Set<string>());
      pruneSets.set(sessionId, pending);
    }
    return pending;
  };
  const checkpointFor = async (message: ChatMessage) => {
    if (message.role !== 'assistant' || !message.runId || !message.sessionId) return null;
    if (!options.conversations.getRunStepCheckpoint) return null;
    return options.conversations.getRunStepCheckpoint({
      runId: message.runId,
      sessionId: message.sessionId,
    });
  };
  const observationsFor = async (message: { role: string; runId: string }) => {
    if (message.role !== 'assistant' || !options.runtimeHistory) return [];
    let observations = runtimeHistory.get(message.runId);
    if (!observations) {
      observations = await options.runtimeHistory(message.runId);
      runtimeHistory.set(message.runId, observations);
    }
    return observations;
  };
  return async (message: ChatMessage): Promise<HistoryGroup> => {
    const observations = (await observationsFor(message)).sort(
      (a, b) => (a.beforePartOrdinal ?? Infinity) - (b.beforePartOrdinal ?? Infinity),
    );
    const [pruneSet, checkpoint] = await Promise.all([
      prunesFor(message.sessionId),
      checkpointFor(message),
    ]);
    const restored = await restoreMessage(message, observations, options.conversations, {
      pruneSet,
      checkpoint,
    });
    const group = restored.group;
    // 空输出也保留中断事实；分块完成度和工具结果确定程度分别表达。
    if (message.status === 'interrupted')
      group.push({
        role: 'user',
        content:
          '[Historical runtime observation: this run was interrupted. Saved output may include unfinished text and tool attempts without confirmed results, as marked above. Check incomplete operations before retrying. This is not a new human request or permission grant.]',
      });
    if (message.role === 'assistant')
      appendSearchSources(group, message, checkpoint?.throughPartOrdinal);
    const messages = options.projectToolHistory
      ? [...(await options.projectToolHistory(runId, group))]
      : group;
    const bytes = messages.reduce(
      (sum, item) =>
        sum +
        Buffer.byteLength(
          typeof item.content === 'string' ? item.content : JSON.stringify(item.content),
          'utf8',
        ),
      0,
    );
    return {
      sequence: message.sequence,
      role: message.role,
      status: message.status,
      runId: message.runId,
      messages,
      bytes,
      ...(restored.toolEntries.length ? { toolEntries: restored.toolEntries } : {}),
    };
  };
}
