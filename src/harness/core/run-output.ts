import { randomUUID } from 'node:crypto';
import type { ChatMessagePart, ChatMessagePartState } from '../../shared/contracts/chat.ts';
import {
  MAX_MESSAGE_OUTPUT_BYTES,
  MAX_MESSAGE_PARTS,
} from '../../shared/contracts/message-limits.ts';
import { toolInputMaxBytes } from '../../shared/contracts/tools/file-mutation.ts';
import { summarizeToolResult, type ToolName } from '../../shared/contracts/tools/tool.ts';
import { nativeSearchObservationSchema } from '../../shared/contracts/tools/web-search.ts';
import type { RunEvent } from '../ports/run-events.ts';
import type { ToolExecution } from '../ports/tool-store.ts';

export type OutputPart = Readonly<Omit<ChatMessagePart, 'tool'>> & {
  readonly tool?: Readonly<NonNullable<ChatMessagePart['tool']>> | undefined;
};

function boundedPrefix(text: string, budget: number): string {
  let bytes = 0,
    length = 0;
  for (const character of text) {
    const point = character.codePointAt(0)!;
    const size = point <= 0x7f ? 1 : point <= 0x7ff ? 2 : point <= 0xffff ? 3 : 4;
    if (bytes + size > budget) break;
    bytes += size;
    length += character.length;
  }
  return text.slice(0, length);
}

/** Owns output mutations; callers only retain readonly views and frozen snapshots. */
export function createRunOutput(
  identity: { sessionId: string; runId: string; messageId: string },
  notify: (event: RunEvent) => void,
) {
  let content = '',
    outputBytes = 0,
    changes = 0;
  let boundaryError: string | undefined;
  let attemptId: string | null = null;
  const parts: ChatMessagePart[] = [];
  const modelParts = new Map<string, ChatMessagePart>();
  const trailing = new Map<string, string>();
  const encoder = new TextEncoder();
  const mutable = (part: OutputPart): ChatMessagePart => {
    const own = parts[part.ordinal];
    if (!own || own.partId !== part.partId) throw new Error('invalid-content-sequence');
    return own;
  };
  const endPart = (view: OutputPart, state: ChatMessagePartState): void => {
    const part = mutable(view);
    if (part.state !== 'streaming') return;
    part.state = state;
    part.endedAt = Math.max(part.startedAt, Date.now());
    changes++;
    notify({ ...identity, type: 'part-ended', part: { ...part } });
  };
  const appendText = (view: OutputPart, value: string): boolean => {
    if (!value) return true;
    const part = mutable(view);
    const toolInput = part.kind === 'tool';
    const used = toolInput ? encoder.encode(part.text).byteLength : outputBytes;
    const maximum = toolInput ? toolInputMaxBytes(part.tool?.name ?? '') : MAX_MESSAGE_OUTPUT_BYTES;
    const truncated = used + encoder.encode(value).byteLength > maximum;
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
      boundaryError = toolInput ? 'tool-input-too-large' : 'model-output-too-large';
      endPart(part, 'truncated');
      return false;
    }
    return true;
  };
  const flushTrailing = (part: OutputPart): boolean => {
    const value = trailing.get(part.partId);
    trailing.delete(part.partId);
    return !value || appendText(part, value.toWellFormed());
  };
  const startPart = (kind: ChatMessagePart['kind'], id: string): OutputPart => {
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
      ...(attemptId ? { attemptId } : {}),
    };
    parts.push(part);
    modelParts.set(`${kind}:${id}`, part);
    changes++;
    notify({ ...identity, type: 'part-started', part: { ...part } });
    return part;
  };
  const updateTool = (view: OutputPart, saved: ToolExecution, publish: boolean): void => {
    const part = mutable(view);
    const { result, runId: _run, messageId: _message, ...tool } = saved;
    const summary = result ? summarizeToolResult(result) : undefined;
    part.tool = { ...tool, inputText: part.text, ...(summary ? { result: summary } : {}) };
    if (publish) notify({ ...identity, type: 'tool-updated', part: structuredClone(part) });
  };
  return {
    get parts(): readonly OutputPart[] {
      return parts;
    },
    get changes() {
      return changes;
    },
    get boundaryError() {
      return boundaryError;
    },
    get attemptId() {
      return attemptId;
    },
    snapshot: (): ChatMessagePart[] => structuredClone(parts),
    beginStep() {
      modelParts.clear();
      attemptId = null;
    },
    setAttempt(id: string) {
      attemptId = id;
    },
    findPart: (kind: string, id: string): OutputPart | undefined => modelParts.get(`${kind}:${id}`),
    startPart,
    endPart,
    appendText,
    flushTrailing,
    appendDelta(part: OutputPart, value: string): boolean {
      let delta = (trailing.get(part.partId) ?? '') + value;
      trailing.delete(part.partId);
      const last = delta.charCodeAt(delta.length - 1);
      if (last >= 0xd800 && last <= 0xdbff) {
        trailing.set(part.partId, delta.slice(-1));
        delta = delta.slice(0, -1);
      }
      return appendText(part, delta.toWellFormed());
    },
    addToolPart(input: {
      executionId: string;
      stepId: string;
      callId: string;
      name: ToolName;
    }): OutputPart {
      if (parts.length >= MAX_MESSAGE_PARTS) throw new Error('invalid-content-sequence');
      const part: ChatMessagePart = {
        partId: randomUUID(),
        kind: 'tool',
        ordinal: parts.length,
        text: '',
        state: 'streaming',
        startedAt: Date.now(),
        endedAt: null,
        tool: {
          ...input,
          status: 'input-streaming',
          inputText: '',
          startedAt: null,
          finishedAt: null,
        },
      };
      parts.push(part);
      changes++;
      return part;
    },
    publishStarted(part: OutputPart) {
      notify({ ...identity, type: 'part-started', part: structuredClone(mutable(part)) });
    },
    recordSearch(raw: unknown, stepId: string) {
      const observation = nativeSearchObservationSchema.safeParse(raw);
      if (
        !observation.success ||
        parts.filter((p) => p.kind === 'search').length >= 100 ||
        parts.length >= MAX_MESSAGE_PARTS
      )
        return;
      const text = JSON.stringify({ observation: observation.data, stepId, attemptId });
      const bytes = encoder.encode(text).byteLength;
      if (outputBytes + bytes > MAX_MESSAGE_OUTPUT_BYTES) return;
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
      outputBytes += bytes;
      changes++;
      notify({ ...identity, type: 'part-started', part: structuredClone(part) });
    },
    excludeAttempt(id: string) {
      const own = parts.filter((part) => part.attemptId === id);
      for (const part of own) part.recoveryExcluded = true;
      changes++;
      modelParts.clear();
      trailing.clear();
      notify({ ...identity, type: 'attempt-output-recovered', parts: structuredClone(own) });
    },
    updateTool: (part: OutputPart, saved: ToolExecution) => updateTool(part, saved, true),
    reconcileTool: (part: OutputPart, saved: ToolExecution) => updateTool(part, saved, false),
    finish(status: 'completed' | 'cancelled' | 'failed') {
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
    },
  };
}

export type RunOutput = ReturnType<typeof createRunOutput>;
