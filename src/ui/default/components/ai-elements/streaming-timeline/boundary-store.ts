export interface StreamingTimelineIdentity {
  sessionId: string;
  runId: string;
  messageId: string;
  partId: string;
  partOrdinal: number;
  attemptId: string;
}

export interface StreamingBoundaryEntry {
  /** 虚拟列表卸载前已显现的单元数量；重挂时前缀直接显示，仅新增尾部淡入。 */
  immediateUnitCount: number;
  /** 订阅快照抵达时该分块的原始文本（仅非空快照记录），用于首挂载按前缀直接显示。 */
  immediateText?: string | undefined;
  /** 上次记录时的文本长度。 */
  lastTextLen: number;
}

export interface SnapshotPartLike {
  partId: string;
  kind: string;
  ordinal: number;
  text: string;
  state: string;
  attemptId?: string | undefined;
}

export interface SnapshotMessageLike {
  sessionId: string;
  runId: string;
  messageId: string;
  role: string;
  status: string;
  parts: readonly SnapshotPartLike[];
}

export function streamingPartKey(identity: StreamingTimelineIdentity): string {
  return [
    identity.sessionId,
    identity.runId,
    identity.messageId,
    identity.partId,
    String(identity.partOrdinal),
    identity.attemptId,
  ].join('\0');
}

/**
 * 视图层轻量边界记录：只记录当前活跃会话流式分块的快照边界与虚拟列表卸载前已显示的单元数。
 * 随会话切换、重同步和运行结束清理；不修改消息原文或持久状态。
 */
export class StreamingBoundaryStore {
  private readonly entries = new Map<string, StreamingBoundaryEntry>();

  get size(): number {
    return this.entries.size;
  }

  get(identity: StreamingTimelineIdentity): StreamingBoundaryEntry | undefined {
    return this.entries.get(streamingPartKey(identity));
  }

  /**
   * 订阅快照抵达时记录所有进行中且已有文本的分块边界。
   * 文本为空的分块不记录；刚由本窗口发起的新运行（excludeRunId）不把竞态首片当成快照直接显示。
   */
  recordSnapshot(messages: readonly SnapshotMessageLike[], excludeRunId?: string): void {
    for (const message of messages) {
      if (message.role !== 'assistant' || message.status !== 'partial') continue;
      if (excludeRunId && message.runId === excludeRunId) continue;
      for (const part of message.parts) {
        if (part.kind !== 'text' || part.state !== 'streaming' || part.text.length === 0) continue;
        const key = streamingPartKey({
          sessionId: message.sessionId,
          runId: message.runId,
          messageId: message.messageId,
          partId: part.partId,
          partOrdinal: part.ordinal,
          attemptId: part.attemptId ?? '',
        });
        const existing = this.entries.get(key);
        this.entries.set(key, {
          immediateUnitCount: existing?.immediateUnitCount ?? 0,
          immediateText: part.text,
          lastTextLen: part.text.length,
        });
      }
    }
  }

  /** 虚拟列表滚出卸载时记录已显现的单元数量，重挂后继续对新增尾部淡入。 */
  recordUnmount(
    identity: StreamingTimelineIdentity,
    revealedUnitCount: number,
    textLen: number,
  ): void {
    if (revealedUnitCount <= 0) return;
    const key = streamingPartKey(identity);
    const existing = this.entries.get(key);
    this.entries.set(key, {
      immediateUnitCount: Math.max(existing?.immediateUnitCount ?? 0, revealedUnitCount),
      lastTextLen: Math.max(existing?.lastTextLen ?? 0, textLen),
    });
  }

  clearSession(sessionId: string): void {
    const prefix = `${sessionId}\0`;
    for (const key of this.entries.keys()) {
      if (key.startsWith(prefix)) this.entries.delete(key);
    }
  }

  clear(): void {
    this.entries.clear();
  }
}
