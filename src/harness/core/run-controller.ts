import { randomUUID } from 'node:crypto';
import type { ModelMessage } from 'ai';
import type { ChatEvent } from '../../shared/contracts/chat.ts';
import type { ModelDriver } from '../ports/model-driver.ts';
import type { FinishRun, RunRecord, RunStore } from '../ports/run-store.ts';

const PERSIST_INTERVAL_MS = 250;
const MAX_OUTPUT_BYTES = 1_048_576;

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

export function createRunController(options: {
  store: RunStore;
  emit: (event: ChatEvent) => void;
}) {
  const active = new Map<string, { controller: AbortController; done: Promise<void> }>();
  const admissions = new Set<Promise<RunRecord>>();
  let closed = false;
  let disposal: Promise<void> | undefined;
  let unconfirmed = false;

  const notify = (event: ChatEvent): void => {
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
    let persistedContent = '';
    let revision = 0;
    let attemptedRevision = 0;
    let persistFailed = false;
    let pendingWrite: Promise<void> | undefined;
    let status: FinishRun['status'] = 'failed';
    let errorCode: string | undefined = 'invalid-response';
    const encoder = new TextEncoder();
    const notifyUnconfirmed = (): void => {
      unconfirmed = true;
      notify({
        type: 'run-unconfirmed',
        sessionId: record.sessionId,
        runId: record.runId,
        messageId: record.outputMessageId,
        errorCode: 'conversation-storage-failed',
      });
    };

    const persist = (): Promise<void> => {
      if (pendingWrite) return pendingWrite;
      if (persistFailed || content === persistedContent) return Promise.resolve();
      const snapshot = content;
      const nextRevision = revision + 1;
      attemptedRevision = nextRevision;
      pendingWrite = (async () => {
        try {
          await options.store.saveOutput({
            runId: record.runId,
            revision: nextRevision,
            content: snapshot,
          });
          revision = nextRevision;
          persistedContent = snapshot;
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
          if (event.type === 'text-delta') {
            const deltaBytes = encoder.encode(event.delta).byteLength;
            if (outputBytes + deltaBytes > MAX_OUTPUT_BYTES) {
              errorCode = 'model-output-too-large';
              break;
            }
            const offset = content.length;
            content += event.delta;
            outputBytes += deltaBytes;
            notify({
              type: 'output-delta',
              sessionId: record.sessionId,
              runId: record.runId,
              messageId: record.outputMessageId,
              offset,
              delta: event.delta,
            });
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
      await persist();
      if (persistFailed) {
        status = 'failed';
        errorCode = 'conversation-storage-failed';
      } else if (controller.signal.aborted) {
        status = 'cancelled';
        errorCode = undefined;
      }
      controller.abort();
      // 失败回执不能证明快照未提交；用更高版本收尾，兼容已写入但回执丢失。
      const finalRevision = persistFailed ? attemptedRevision + 1 : Math.max(1, revision);
      try {
        const finished = await options.store.finishRun({
          runId: record.runId,
          revision: finalRevision,
          content,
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
