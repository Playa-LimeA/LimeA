/** 主会话与其侧聊会话的一对一归属。 */
export interface SideChat {
  parentSessionId: string;
  sideSessionId: string;
  createdAt: number;
}

/** 侧聊一轮提问的引用范围：可读主会话截至 throughSequence（含）的记录。 */
export interface SideChatTurnReference {
  parentSessionId: string;
  focusMessageId: string | null;
  throughSequence: number;
}

export interface SideChatTurn extends SideChatTurnReference {
  runId: string;
  /** 选中消息的开头片段，供界面标注引用来源；未选中消息时为 null。 */
  focusExcerpt: string | null;
  createdAt: number;
}

/** 主聊中可作为侧聊参考的一条消息正文。 */
export interface SideChatSourceMessage {
  inputContext?:
    import('../../shared/contracts/message-input-context.ts').MessageInputContext | undefined;
  messageId: string;
  sequence: number;
  role: 'user' | 'assistant';
  content: string;
}

export interface SideChatStore {
  /** 主会话已有侧聊时原样返回；否则以 sideSessionId 创建侧聊会话并记录归属。 */
  ensureSideChat(input: {
    parentSessionId: string;
    sideSessionId: string;
    title: string;
  }): Promise<SideChat>;
  getSideChat(parentSessionId: string): Promise<SideChat | null>;
  /** 侧聊会话对应的主会话；不是侧聊会话时返回 null。 */
  getSideChatParent(sideSessionId: string): Promise<string | null>;
  /**
   * 确定本轮引用范围。指定消息时以该消息为截止点，须是主会话中已完成的消息；
   * 未指定时取主会话最新一条已完成的助手消息，没有时为 0。
   */
  resolveSideChatReference(input: {
    parentSessionId: string;
    focusMessageId?: string;
  }): Promise<SideChatTurnReference>;
  recordSideChatTurn(
    input: SideChatTurnReference & { runId: string; sideSessionId: string },
  ): Promise<void>;
  listSideChatTurns(sideSessionId: string): Promise<SideChatTurn[]>;
  /** 主会话在 (afterSequence, throughSequence] 内已完成的用户与助手消息，按序号从新到旧，至多 limit 条。 */
  readSideChatSource(input: {
    parentSessionId: string;
    afterSequence: number;
    throughSequence: number;
    limit: number;
  }): Promise<SideChatSourceMessage[]>;
}
