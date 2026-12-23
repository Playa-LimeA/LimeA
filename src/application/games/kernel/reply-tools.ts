import { replyTableName, type ReplyTable } from '../../../shared/games/reply-table.ts';
import {
  inviteReplyName,
  inviteReplySchema,
  type InviteReply,
  type StaffRole,
} from '../../../shared/games/limea-world/chat-invite.ts';
import {
  listAssetsName,
  publishPostName,
  type ChatPost,
  type ListAssets,
} from '../../../shared/games/limea-world/chat-post.ts';
import {
  approveProposalName,
  rejectProposalName,
  reviseProposalName,
  submitProposalName,
  type ChatDecision,
  type ChatProposal,
  type ChatRevision,
} from '../../../shared/games/limea-world/chat-proposal.ts';
import {
  readSiteName,
  searchWorldName,
  type WebLookup,
} from '../../../shared/games/limea-world/chat-web.ts';
import type { WorldActivity } from '../../../shared/games/limea-world/world.ts';

interface FinalActions {
  submitProposal?: (input: ChatProposal) => unknown;
  reviseProposal?: (input: ChatRevision) => unknown;
  approveProposal?: (input: ChatDecision) => unknown;
  rejectProposal?: (input: ChatDecision) => unknown;
  publishPost?: (input: ChatPost) => unknown;
}
interface Invitation {
  roles: readonly StaffRole[];
  submit(input: InviteReply): unknown;
}
export interface ReplyHandlers extends FinalActions {
  onReplyTable?: (table: ReplyTable) => void;
  web?: WebLookup<string>;
  listAssets?: (input: ListAssets) => string;
  chatLoop?: {
    /** 已扣除当前和其余待发言者的保底次数。 */
    spare: number;
    allowCorrection?: boolean;
    onActivity: (activity: WorldActivity) => void;
    inviteReply?: Invitation;
  };
}
export interface ModelReplyTools extends FinalActions {
  /** 每步重新读取允许声明的工具。普通正文始终可用。 */
  worldTools?: () => readonly string[];
  /** 只给已有只读回执的普通发言一次正文纠正机会，复用续答额度。 */
  beginReplyCorrection?: (usage: unknown) => Promise<boolean>;
  inviteReply?: Invitation;
  beginTableReply?: (table: ReplyTable, usage?: unknown) => Promise<void>;
  web?: WebLookup<Promise<string>>;
  listAssets?: (input: ListAssets, usage?: unknown) => Promise<string>;
}

export const maxSpeechCalls = 5;

/** 一次发言只持有本轮授权。声明和执行使用同一份清单，切换调用记录时所有工具都不可重入。 */
export function createReplySession(
  input: ReplyHandlers,
  signal: AbortSignal,
  continueReply: (usage: unknown) => Promise<void>,
) {
  const { chatLoop: loop, web, onReplyTable, listAssets } = input;
  const invite = loop?.inviteReply;
  let spare = loop ? Math.min(loop.spare, maxSpeechCalls - 1) : 2;
  const tools: ModelReplyTools = {};
  let available: string[] = [];
  let closed = false;
  let canCorrect = false;
  function claim(name: string, error: string) {
    signal.throwIfAborted();
    if (closed || !available.includes(name)) throw new Error(error);
    canCorrect = false;
    available = [];
  }
  function terminal<T>(
    name: string,
    receive: (draft: T) => unknown,
    error = 'game-proposal-unavailable',
  ) {
    available.push(name);
    return (draft: T) => {
      claim(name, error);
      closed = true;
      return receive(draft);
    };
  }
  if (input.submitProposal)
    tools.submitProposal = terminal(submitProposalName, input.submitProposal);
  if (input.reviseProposal)
    tools.reviseProposal = terminal(reviseProposalName, input.reviseProposal);
  if (input.approveProposal)
    tools.approveProposal = terminal(approveProposalName, input.approveProposal);
  if (input.rejectProposal)
    tools.rejectProposal = terminal(rejectProposalName, input.rejectProposal);
  if (input.publishPost)
    tools.publishPost = terminal(publishPostName, input.publishPost, 'game-post-unavailable');
  if (invite && invite.roles.length && spare > 0) {
    const schema = inviteReplySchema(invite.roles);
    tools.inviteReply = {
      roles: invite.roles,
      submit: terminal<InviteReply>(
        inviteReplyName,
        (draft) => invite.submit(schema.parse(draft)),
        'game-invite-unavailable',
      ),
    };
  }
  if (loop) tools.worldTools = () => (signal.aborted || closed ? [] : [...available]);

  async function resume(activity: WorldActivity, usage: unknown) {
    await continueReply(usage);
    signal.throwIfAborted();
    if (closed) throw new Error('game-model-call-inactive');
    spare--;
    // 读取不受信的网页后不再提供写操作。旧规则及市场分析维持搜索后只读一站。
    if (activity === 'search' || activity === 'read') {
      if (loop && spare > 0) {
        available.push(searchWorldName, readSiteName);
        if (onReplyTable) available.push(replyTableName);
      } else if (!loop && activity === 'search' && web?.canReadAfterSearch) {
        available.push(readSiteName);
      }
    } else if (activity === 'assets') {
      if (loop && spare > 0) available.push(listAssetsName);
      if (input.publishPost) available.push(publishPostName);
    }
    canCorrect =
      spare > 0 && (activity === 'search' || activity === 'read' || activity === 'table');
    loop?.onActivity(activity);
  }
  if (loop?.allowCorrection) {
    tools.beginReplyCorrection = async (usage) => {
      signal.throwIfAborted();
      if (closed || !canCorrect) return false;
      // 关闭所有工具后再结算。纠正只给正文，不能再次读取、制表、点名或写入。
      canCorrect = false;
      available = [];
      await resume('correct', usage);
      return true;
    };
  }
  if (spare > 0 && onReplyTable) {
    available.push(replyTableName);
    tools.beginTableReply = async (table, usage) => {
      claim(replyTableName, 'game-table-unavailable');
      await resume('table', usage);
      onReplyTable(table);
    };
  }
  if (spare > 0 && listAssets) {
    available.push(listAssetsName);
    tools.listAssets = async (query, usage) => {
      claim(listAssetsName, 'game-assets-unavailable');
      const assets = listAssets(query);
      await resume('assets', usage);
      return assets;
    };
  }
  if (spare > 0 && web) {
    available.push(searchWorldName, readSiteName);
    tools.web = {
      ...web,
      async lookup(query, usage) {
        const site = 'domain' in query;
        claim(site ? readSiteName : searchWorldName, 'game-search-unavailable');
        const result = web.lookup(query);
        await resume(site ? 'read' : 'search', usage);
        return result;
      },
    };
  }
  return {
    tools,
    close() {
      closed = true;
    },
  };
}
