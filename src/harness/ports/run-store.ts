import type { ChatRun, ChatMessagePart } from '../../shared/contracts/chat.ts';
import type { PermissionMode } from '../../shared/contracts/workspaces.ts';
import type { ExternalWorkBinding } from '../../shared/contracts/team-work.ts';

export type RunRecord = ChatRun;
export type RunStatus = RunRecord['status'];

export interface BeginRun {
  teamGroupReply?: import('../../shared/contracts/team-group.ts').TeamGroupRunRef;
  teamWorkSelection?: import('../../shared/contracts/team-work.ts').TeamWorkSelection;
  teamWorkTaskId?: string;
  externalAuthorizationId?: string;
  externalWorkBinding?: ExternalWorkBinding;
  /**
   * 与用户消息同事务绑定的附件：普通发送来自草稿（所有者键由主进程给出），
   * 队列派发来自待发项（与领取队首同事务）。
   */
  attachments?:
    | {
        draftId: string;
        ownerKey: string;
        attachmentIds: string[];
        sha256?: Record<string, string>;
      }
    | { queued: true; attachmentIds: string[]; sha256?: Record<string, string> };
  conversationCommand?: { requestKey: string; attempt: number };
  inputContext?: import('../../shared/contracts/message-input-context.ts').MessageInputContext;
  agentTaskId?: string;
  origin?: 'automation' | 'plugin';
  conversationMode?: import('../../shared/conversation-modes.ts').ActiveConversationMode;
  characterId?: string;
  searchPlan?: import('../../shared/contracts/web-search.ts').SearchPlan;
  shellSnapshot?: import('../../shared/contracts/commands.ts').ShellSnapshot;
  source?: 'user' | 'command-notification';
  notificationExecutions?: string[];
  sessionId: string;
  title?: string;
  workspaceRoot?: string;
  workspaceId?: string;
  projectRevision?: number;
  selectedProjectRevision?: number;
  pinnedProject?: true;
  permissionMode?: PermissionMode;
  /** 本轮生效的思考档位；提交时固化进会话，作为后续轮次的会话活值。 */
  reasoningLevel?: string;
  createSession?: boolean;
  runId: string;
  requestKey: string;
  inputMessageId: string;
  outputMessageId: string;
  content: string;
  modelRef?: string;
  /** 普通排队派发：领取队首与创建运行同事务，版本或调度代次不符时整笔失败。 */
  queuedInput?: { inputId: string; version: number; generation: number };
  /** 普通用户发送：会话已有排队消息时拒绝越过队列。 */
  queueGate?: true;
  /** 存储终态未确认时只核对已存在的请求，不再创建新的运行意图。 */
  onlyExisting?: boolean;
}

type ContentSnapshot =
  { parts: ChatMessagePart[]; content?: never } | { content: string; parts?: never };

export type SaveOutput = ContentSnapshot & {
  runId: string;
  revision: number;
};

export type FinishRun = SaveOutput & {
  status: 'completed' | 'cancelled' | 'failed';
  errorCode?: string;
};

/** 返回值只能表示已提交的事实；beginRun 原子处理同会话忙碌和请求去重。 */
export interface RunStore {
  beginRun(input: BeginRun): Promise<RunRecord>;
  saveOutput(input: SaveOutput): Promise<unknown>;
  finishRun(input: FinishRun): Promise<RunRecord>;
}
