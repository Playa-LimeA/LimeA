export {
  knowledgeMessageBytes,
  KNOWLEDGE_WORKING_SET_BYTES,
} from '../../shared/knowledge-context-budget.ts';
import type { ModelMessage } from 'ai';
import type { KnowledgeStore } from '../ports/knowledge-store.ts';
import type {
  KnowledgeRange,
  KnowledgeRetrievalReceipt,
} from '../../shared/contracts/knowledge.ts';
import {
  isKnowledgeTool,
  knowledgeToolResultSchema,
  type KnowledgeToolResult,
} from '../../shared/contracts/tools/knowledge.ts';
import { knowledgeId } from './knowledge-helpers.ts';

function covers(range: KnowledgeRange, supplied: KnowledgeRange[]) {
  let end = range.start;
  for (const part of supplied
    .filter(
      (part) =>
        part.blockId === range.blockId &&
        part.extractionId === range.extractionId &&
        part.versionId === range.versionId,
    )
    .sort((a, b) => a.start - b.start)) {
    if (part.start > end) break;
    end = Math.max(end, part.end);
  }
  return end >= range.end;
}
function parseResult(value: unknown): KnowledgeToolResult | null {
  if (typeof value !== 'string') return null;
  try {
    const parsed = knowledgeToolResultSchema.safeParse(JSON.parse(value));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
function archivedMetadata(data: KnowledgeToolResult['data']): KnowledgeToolResult['data'] {
  if (data === undefined || new TextEncoder().encode(JSON.stringify(data)).byteLength <= 1536)
    return data;
  const identities: Record<string, string | number | boolean | null> = {};
  const states: Record<string, number> = {};
  function countStates(value: unknown, depth = 0) {
    if (!value || typeof value !== 'object' || depth > 6) return;
    for (const [key, item] of Object.entries(value)) {
      if ((key === 'status' || key === 'outcome') && typeof item === 'string')
        states[item] = (states[item] ?? 0) + 1;
      else if (item && typeof item === 'object') countStates(item, depth + 1);
    }
  }
  countStates(data);
  const important =
    /^(?:.*Id|operationKey|status|generation|inputRevision|revision|error|errorCode|complete|count|total|.*Count)$/u;
  function collect(value: unknown, depth = 0) {
    if (!value || typeof value !== 'object' || depth > 2) return;
    for (const [key, item] of Object.entries(value)) {
      if (Object.keys(identities).length >= 24) return;
      if (
        important.test(key) &&
        (item === null ||
          typeof item === 'number' ||
          typeof item === 'boolean' ||
          typeof item === 'string')
      )
        identities[key] = typeof item === 'string' ? item.slice(0, 256) : item;
      else if (!Array.isArray(item)) collect(item, depth + 1);
    }
  }
  collect(data);
  return {
    archivedData: true,
    identities,
    states,
    instruction:
      '完整结果已保存在原工具执行记录；使用相同专用工具分页重新查询。此概要保留操作状态，不表示未处理事项已解决。',
  };
}
/** Both current-run messages and rebuilt history use this projection; persisted tool facts stay intact. */
export function createKnowledgeContext(store: KnowledgeStore) {
  return {
    async project(runId: string, messages: readonly ModelMessage[]): Promise<ModelMessage[]> {
      const records = new Map<string, KnowledgeToolResult>();
      const failed = new Map<string, string | null>();
      const ranges = new Map<string, KnowledgeRange[]>();
      const receipts = new Map<string, KnowledgeRetrievalReceipt | null>();
      async function archived(result: KnowledgeToolResult) {
        if (!result.receiptId || result.archived) return Boolean(result.archived);
        let receipt = receipts.get(result.receiptId);
        if (receipt === undefined) {
          receipt = await store.getKnowledgeReceipt(result.receiptId);
          receipts.set(result.receiptId, receipt);
        }
        if (!receipt || receipt.runId !== runId) return true;
        if (!receipt.taskId || !receipt.ranges.length) return false;
        let completed = ranges.get(receipt.taskId);
        if (!completed) {
          completed = [];
          let cursor: string | undefined;
          do {
            const page = await store.listKnowledgeCheckpoints({
              taskId: receipt.taskId,
              ...(cursor ? { cursor } : {}),
              limit: 100,
            });
            completed.push(...page.items.flatMap((point) => point.ranges));
            cursor = page.nextCursor ?? undefined;
          } while (cursor);
          ranges.set(receipt.taskId, completed);
        }
        return receipt.ranges.every((range) => covers(range, completed));
      }
      const projected: ModelMessage[] = [];
      for (const message of messages) {
        if (message.role !== 'tool' || !Array.isArray(message.content)) {
          projected.push(message);
          continue;
        }
        const content = [];
        for (const part of message.content) {
          if (
            part.type === 'tool-result' &&
            isKnowledgeTool(part.toolName) &&
            part.output.type === 'error-text'
          ) {
            failed.set(
              part.toolCallId,
              /\[knowledge-execution:([A-Za-z0-9_-]+)\]/u.exec(part.output.value)?.[1] ?? null,
            );
          }
          if (
            part.type !== 'tool-result' ||
            !isKnowledgeTool(part.toolName) ||
            part.output.type !== 'text'
          ) {
            content.push(part);
            continue;
          }
          const parsed = parseResult(part.output.value);
          if (!parsed) {
            content.push(part);
            continue;
          }
          let result = parsed;
          const oldRun =
            'runId' in parsed && typeof parsed.runId === 'string' && parsed.runId !== runId;
          if ((await archived(parsed)) || oldRun) {
            const { content: _body, ...metadata } = parsed;
            result = {
              ...metadata,
              ...(oldRun && metadata.data !== undefined
                ? { data: archivedMetadata(metadata.data) }
                : {}),
              archived: true,
              summary:
                parsed.tool === 'KnowledgeWritePage' && parsed.action === 'get'
                  ? '候选正文已归档；通过 KnowledgeWritePage get，使用保留的 changeSetId/pageId 分页回查。操作结果与待处理状态保持有效。'
                  : parsed.receiptId
                    ? '正文已归档，可用 KnowledgeRead receipt 回查；此记录保留实际操作结果，不代表未处理范围已完成。'
                    : '旧轮结果已归档为有界概要；完整结果保存在原工具执行记录，可调用相同专用工具分页重新查询。未决、失败和未知状态仍需核对。',
            };
          }
          records.set(part.toolCallId, result);
          content.push({
            ...part,
            output: { type: 'text' as const, value: JSON.stringify(result) },
          });
        }
        projected.push({ ...message, content });
      }
      return projected.map((message) => {
        if (message.role !== 'assistant' || !Array.isArray(message.content)) return message;
        return {
          ...message,
          content: message.content.map((part) => {
            if (part.type !== 'tool-call' || !isKnowledgeTool(part.toolName)) return part;
            const result = records.get(part.toolCallId);
            if (!part.input || typeof part.input !== 'object') return part;
            const input = part.input as Record<string, unknown>;
            if (
              failed.has(part.toolCallId) &&
              new TextEncoder().encode(JSON.stringify(input)).byteLength > 2048
            )
              return {
                ...part,
                input: {
                  archivedInput: true,
                  originalAction: typeof input.action === 'string' ? input.action : 'read',
                  executionId: failed.get(part.toolCallId),
                  summary:
                    '失败或未知调用的大参数已归档；不表示草稿已保存，也不能据此重放。用 KnowledgeRead target=operation 与 executionId 回查原始执行记录并核对副作用。',
                  metadata: archivedMetadata(input as KnowledgeToolResult['data']),
                },
              };
            if (!result) return part;
            if (
              result.archived &&
              new TextEncoder().encode(JSON.stringify(input)).byteLength > 2048
            )
              return {
                ...part,
                input: {
                  archivedInput: true,
                  originalAction: typeof input.action === 'string' ? input.action : 'read',
                  summary:
                    '原参数已保存在原工具执行记录；以下是明确的历史概要，不能作为可重放参数。',
                  metadata: archivedMetadata(input as KnowledgeToolResult['data']),
                },
              };
            if (part.toolName === 'KnowledgeWritePage' && Array.isArray(input.candidates))
              return {
                ...part,
                input: {
                  ...input,
                  candidates: input.candidates.map((candidate: Record<string, unknown>) => ({
                    ...candidate,
                    content:
                      '[Persisted candidate body archived. Inspect the returned changeSetId/page revision before editing or retrying.]',
                  })),
                },
              };
            if (part.toolName === 'KnowledgeTask' && input.action === 'checkpoint' && result.data)
              return {
                ...part,
                input: {
                  ...input,
                  note: '[Persisted checkpoint note archived. Read the returned checkpointId to retrieve it.]',
                },
              };
            return part;
          }),
        };
      });
    },
    async delivered(runId: string, attemptId: string, messages: readonly ModelMessage[]) {
      const seen = new Set<string>();
      for (const message of messages) {
        if (message.role !== 'tool' || !Array.isArray(message.content)) continue;
        for (const part of message.content) {
          if (
            part.type !== 'tool-result' ||
            !isKnowledgeTool(part.toolName) ||
            part.output.type !== 'text'
          )
            continue;
          const result = parseResult(part.output.value);
          if (!result?.receiptId || seen.has(result.receiptId)) continue;
          seen.add(result.receiptId);
          const receipt = await store.getKnowledgeReceipt(result.receiptId);
          if (!receipt || receipt.runId !== runId) continue;
          const bodyIncluded = !result.archived && result.content === receipt.content;
          await store.recordKnowledgeDelivery({
            deliveryId: knowledgeId('kd', attemptId, receipt.receiptId),
            receiptId: receipt.receiptId,
            attemptId,
            projectionVersion: 'knowledge-v1',
            ranges: bodyIncluded ? receipt.ranges : [],
            bodyIncluded,
            createdAt: Date.now(),
          });
        }
      }
    },
  };
}
