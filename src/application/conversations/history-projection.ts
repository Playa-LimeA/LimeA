import { modelInputContent } from './message-input-context.ts';
import type { ModelMessage } from 'ai';
import type { HistoricalRunObservation } from '../../harness/ports/run-coordination.ts';
import type { ChatMessage } from '../../shared/contracts/chat.ts';
import { modelVisibleToolResult } from '../../shared/contracts/tools/tool.ts';
import { nativeSearchPartSchema } from '../../shared/contracts/tools/web-search.ts';
import { knowledgeErrorReference } from '../../shared/contracts/tools/knowledge.ts';
import type { ConversationStore } from '../ports/conversation-store.ts';
import { ChatServiceError } from './errors.ts';
import { historicalToolObservation, unfinishedTextObservation } from './history-observations.ts';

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
}
type ProjectionStore = Pick<ConversationStore, 'getToolExecution' | 'getQuestion'>;

async function appendTool(
  group: ModelMessage[],
  store: ProjectionStore,
  executionId: string,
  fragment: string,
  text: string,
) {
  const record = await store.getToolExecution(executionId);
  if (!record) throw new ChatServiceError('tool-record-missing', '历史工具执行记录不存在');
  const observation = await historicalToolObservation(store, record, fragment);
  if (!['succeeded', 'failed'].includes(record.status)) {
    if (text) {
      group.push({ role: 'assistant', content: text });
    }
    if (observation) group.push(observation);
    return;
  }
  let input: unknown = record.input;
  if (!input) {
    try {
      input = JSON.parse(fragment);
    } catch {
      input = {};
    }
  }
  group.push({
    role: 'assistant',
    content: [
      ...(text ? [{ type: 'text' as const, text }] : []),
      { type: 'tool-call', toolCallId: record.callId, toolName: record.name, input },
    ],
  });
  group.push({
    role: 'tool',
    content: [
      {
        type: 'tool-result',
        toolCallId: record.callId,
        toolName: record.name,
        output: record.result
          ? {
              type: 'text',
              value: JSON.stringify(modelVisibleToolResult(record.result, record.executionId)),
            }
          : {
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
  });
  if (observation) group.push(observation);
}

async function restoreMessage(
  message: ChatMessage,
  observations: HistoricalRunObservation[],
  store: ProjectionStore,
) {
  const group: ModelMessage[] = [];
  if (message.role === 'user' || !message.parts.length) {
    group.push(...observations.filter((o) => o.beforePartOrdinal === 0).map((o) => o.message));
    if (message.content) {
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
    return group;
  }
  let text = '';
  let observationIndex = 0;
  for (const part of message.parts) {
    if (part.recoveryExcluded) continue;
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
    await appendTool(group, store, part.tool.executionId, part.text, text);
    text = '';
  }
  if (text) group.push({ role: 'assistant', content: text });
  group.push(...observations.slice(observationIndex).map((o) => o.message));
  return group;
}

function appendSearchSources(group: ModelMessage[], message: ChatMessage) {
  const sources = new Map<string, { title: string; url: string }>();
  for (const part of message.parts) {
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
    const group = await restoreMessage(message, observations, options.conversations);
    // 空输出也保留中断事实；分块完成度和工具结果确定程度分别表达。
    if (message.status === 'interrupted')
      group.push({
        role: 'user',
        content:
          '[Historical runtime observation: this run was interrupted. Saved output may include unfinished text and tool attempts without confirmed results, as marked above. Check incomplete operations before retrying. This is not a new human request or permission grant.]',
      });
    if (message.role === 'assistant') appendSearchSources(group, message);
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
    };
  };
}
