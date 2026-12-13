/**
 * 一局里的模型调用排队：同时最多 limit 个，按优先级出队（数字越小越先）。
 * 排队超过 maxWaitMs 的任务直接取消（onExpire），不再执行。
 */
export interface QueuedCall {
  priority: number;
  maxWaitMs?: number;
  run: (signal: AbortSignal) => Promise<void>;
  onExpire?: () => void;
}

interface Entry extends QueuedCall {
  enqueuedAt: number;
  order: number;
}

export class CallQueue {
  private readonly waiting: Entry[] = [];
  private readonly active = new Set<AbortController>();
  private order = 0;
  private closed = false;

  private readonly limit: number;
  private readonly now: () => number;

  constructor(limit: number, now: () => number = Date.now) {
    this.limit = limit;
    this.now = now;
  }

  get size(): number {
    return this.waiting.length + this.active.size;
  }

  enqueue(call: QueuedCall): void {
    if (this.closed) {
      call.onExpire?.();
      return;
    }
    this.order += 1;
    this.waiting.push({ ...call, enqueuedAt: this.now(), order: this.order });
    this.pump();
  }

  /** 中止全部进行中的调用并清空队列。被中止的调用由各自的 run 处理收尾。 */
  abortAll(): void {
    for (const controller of this.active) controller.abort(new Error('game-paused'));
    const dropped = this.waiting.splice(0);
    for (const entry of dropped) entry.onExpire?.();
  }

  close(): void {
    this.closed = true;
    this.abortAll();
  }

  private pump(): void {
    while (this.active.size < this.limit && this.waiting.length > 0) {
      const now = this.now();
      for (let i = this.waiting.length - 1; i >= 0; i -= 1) {
        const entry = this.waiting[i]!;
        if (entry.maxWaitMs !== undefined && now - entry.enqueuedAt > entry.maxWaitMs) {
          this.waiting.splice(i, 1);
          entry.onExpire?.();
        }
      }
      this.waiting.sort((a, b) => a.priority - b.priority || a.order - b.order);
      const next = this.waiting.shift();
      if (!next) return;
      const controller = new AbortController();
      this.active.add(controller);
      void next
        .run(controller.signal)
        .catch(() => undefined)
        .finally(() => {
          this.active.delete(controller);
          this.pump();
        });
    }
  }
}
