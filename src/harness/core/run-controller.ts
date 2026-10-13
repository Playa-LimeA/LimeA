import { randomUUID } from 'node:crypto';
import type { ModelMessage } from 'ai';
import type { ChatMessagePart, ChatMessagePartState } from '../../shared/contracts/chat.ts';
import {
  MAX_MESSAGE_OUTPUT_BYTES,
  MAX_MESSAGE_PARTS,
} from '../../shared/contracts/message-limits.ts';
import type { ModelDriver } from '../ports/model-driver.ts';
import type { RunEvent } from '../ports/run-events.ts';
import type { FinishRun, RunRecord, RunStore } from '../ports/run-store.ts';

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
  constructor(readonly code: 'harness-closed' | 'conversation-storage-failed') {
    super(code === 'harness-closed' ? '运行内核正在关闭' : '运行终态未能确认保存');
    this.name = 'HarnessError';
  }
}

export interface StartRun {
  sessionId: string;
  requestKey: string;
  content: string;
  modelRef: string;
  loadHistory: (inputMessageId: string) => Promise<readonly ModelMessage[]>;
  model: ModelDriver;
}

export function createRunController(options: { store: RunStore; emit: (event: RunEvent) => void }) {
  const active = new Map<string, { controller: AbortController; done: Promise<void> }>();
  const admissions = new Set<Promise<RunRecord>>();
  let closed = false;
  let disposal: Promise<void> | undefined;
  let unconfirmed = false;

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
    let status: FinishRun['status'] = 'failed';
    let errorCode: string | undefined = 'invalid-response';
    const encoder = new TextEncoder();
    const identity = {
      sessionId: record.sessionId,
      runId: record.runId,
      messageId: record.outputMessageId,
    };
    const startPart = (kind: ChatMessagePart['kind'], id: string): ChatMessagePart => {
      const key = `${kind}:${id}`;
      if (parts.some((part) => part.state === 'streaming') || parts.length >= MAX_MESSAGE_PARTS)
        throw new Error('invalid-content-sequence');
      const part: ChatMessagePart = {
        partId: randomUUID(),
        kind,
        ordinal: parts.length,
        text: '',
        state: 'streaming',
        startedAt: Date.now(),
        endedAt: null,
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
      const truncated = outputBytes + deltaBytes > MAX_MESSAGE_OUTPUT_BYTES;
      const delta = truncated
        ? boundedPrefix(value, MAX_MESSAGE_OUTPUT_BYTES - outputBytes)
        : value;
      const partOffset = part.text.length;
      part.text += delta;
      outputBytes += encoder.encode(delta).byteLength;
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
        errorCode = 'model-output-too-large';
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
        } catch {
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
      if (controller.signal.aborted) {
        status = 'cancelled';
        errorCode = undefined;
      } else {
        // 先取得同会话运行权，再读历史，避免读完历史后才抢占运行导致上下文陈旧。
        let history: readonly ModelMessage[];
        try {
          history = await input.loadHistory(record.inputMessageId);
        } catch {
          errorCode = 'conversation-storage-failed';
          return;
        }
        if (controller.signal.aborted) return;
        const messages: ModelMessage[] = [...history, { role: 'user', content: input.content }];
        for await (const event of input.model.stream({ messages, signal: controller.signal })) {
          if (controller.signal.aborted) break;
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
            status = 'completed';
            errorCode = undefined;
          } else if (event.type === 'aborted') {
            status = event.reason === 'cancelled' ? 'cancelled' : 'failed';
            errorCode = event.reason === 'timeout' ? 'model-timeout' : undefined;
          } else {
            errorCode = event.code;
          }
          break;
        }
      }
    } catch {
      // 不把供应商异常正文、用户输入或凭据转成界面错误。
      errorCode = 'request-failed';
    } finally {
      clearInterval(timer);
      await pendingWrite;
      for (const part of parts) if (part.state === 'streaming') flushTrailing(part);
      // 先确认最后收到的内容快照；终态事务失败时也能保留已接收的尾部。
      await persist();
      if (persistFailed) {
        status = 'failed';
        errorCode = 'conversation-storage-failed';
      } else if (controller.signal.aborted && errorCode !== 'model-output-too-large') {
        status = 'cancelled';
        errorCode = undefined;
      }
      for (const part of parts)
        endPart(
          part,
          status === 'completed' ? 'complete' : status === 'cancelled' ? 'cancelled' : 'failed',
        );
      controller.abort();
      // 失败回执不能证明快照未提交；用更高版本收尾，兼容已写入但回执丢失。
      const finalRevision = Math.max(revision, attemptedRevision) + 1;
      try {
        const finished = await options.store.finishRun({
          runId: record.runId,
          revision: finalRevision,
          parts: structuredClone(parts),
          status,
          ...(errorCode === undefined ? {} : { errorCode }),
        });
        if (
          finished.status === 'completed' ||
          finished.status === 'cancelled' ||
          finished.status === 'failed'
        ) {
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
      } catch {
        notifyUnconfirmed();
      }
    }
  };

  const admit = async (input: StartRun): Promise<RunRecord> => {
    const requestedRunId = randomUUID();
    const record = await options.store.beginRun({
      sessionId: input.sessionId,
      requestKey: input.requestKey,
      content: input.content,
      modelRef: input.modelRef,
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
      .then(() => execute(input, record, controller))
      .finally(() => {
        active.delete(record.runId);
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
      const entry = active.get(runId);
      if (!entry) return false;
      entry.controller.abort();
      return true;
    },
    dispose(): Promise<void> {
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
