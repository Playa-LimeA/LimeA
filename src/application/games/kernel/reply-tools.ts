import { replyTableName, type ReplyTable } from '../../../shared/games/reply-table.ts';
import { speechFollowups } from '../../../shared/games/limea-world/director.ts';
import {
  inviteReplyName,
  inviteReplySchema,
  type InviteReply,
  type StaffRole,
} from '../../../shared/games/limea-world/chat-invite.ts';
import {
  checkWorkloadName,
  listColleaguesName,
  replyMessageName,
  replyMessageSchema,
  sendMessageName,
  sendMessageSchema,
  type MailHandlers,
  type MailTools,
} from '../../../shared/games/limea-world/chat-mail.ts';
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
  mail?: MailHandlers;
  web?: WebLookup<string>;
  listAssets?: (input: ListAssets) => string;
  chatLoop?: {
    /** 已扣除当前和其余待发言者的保底次数。 */
    spare: number;
    /** 当前成员的发言上限，含首次回答。 */
    speechCallLimit?: number;
    allowCorrection?: boolean;
    onActivity: (activity: WorldActivity) => void;
    inviteReply?: Invitation;
  };
}
export interface ModelReplyTools extends FinalActions {
  mail?: MailTools;
  /** 每步重新读取允许声明的工具。普通正文始终可用。 */
  worldTools?: () => readonly string[];
  /** 只给已有只读回执的普通发言一次正文纠正机会，复用续答额度。 */
  beginReplyCorrection?: (usage: unknown) => Promise<boolean>;
  inviteReply?: Invitation;
  beginTableReply?: (table: ReplyTable, usage?: unknown) => Promise<void>;
  web?: WebLookup<Promise<string>>;
  listAssets?: (input: ListAssets, usage?: unknown) => Promise<string>;
}

/** 一次发言只持有本轮授权。声明和执行使用同一份清单，切换调用记录时所有工具都不可重入。 */
export function createReplySession(
  input: ReplyHandlers,
  signal: AbortSignal,
  continueReply: (usage: unknown) => Promise<void>,
) {
  const { chatLoop: loop, web, onReplyTable, listAssets } = input;
  const mail = loop && input.mail;
  const invite = loop?.inviteReply;
  const pendingMailQueries = new Set<string>();
  let shared = loop?.spare ?? 2;
  let spare = loop ? speechFollowups(shared, loop.speechCallLimit) : 2;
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
  function terminal<T, Result = unknown>(
    name: string,
    receive: (draft: T) => Result,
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
  if (invite && invite.roles.length && shared > 0) {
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
    shared--;
    spare--;
    // 读取不受信的网页后不再提供写操作。旧规则及市场分析维持搜索后只读一站。
    if (activity === 'search' || activity === 'read') {
      if (loop && spare > 0) {
        available.push(searchWorldName, readSiteName);
        if (onReplyTable) available.push(replyTableName);
      } else if (!loop && activity === 'search' && web?.canReadAfterSearch) {
        available.push(readSiteName);
      }
    } else if (activity === 'colleagues' || activity === 'workload') {
      // 人事查询每项限一次。发送还需为接收方留一次答复额度。
      if (spare > 0 && (!tools.mail?.send || shared > 1)) available.push(...pendingMailQueries);
      if (tools.mail?.send && shared > 0) available.push(sendMessageName);
    } else if (activity === 'assets') {
      if (loop && spare > 0) available.push(listAssetsName);
      if (input.publishPost) available.push(publishPostName);
    }
    canCorrect =
      spare > 0 &&
      (activity === 'search' ||
        activity === 'read' ||
        activity === 'table' ||
        activity === 'colleagues' ||
        activity === 'workload');
    loop?.onActivity(activity);
  }
  function mailQuery(name: string, activity: 'colleagues' | 'workload', read: () => string) {
    pendingMailQueries.add(name);
    available.push(name);
    return async (usage?: unknown) => {
      claim(name, 'game-mail-unavailable');
      pendingMailQueries.delete(name);
      const result = read();
      await resume(activity, usage);
      return result;
    };
  }
  if (mail) {
    const { roles, proposal, send, replies, reply, colleagues, workload } = mail;
    if (reply && (send || colleagues || workload)) throw new Error('game-reply-conflicting-tools');
    const actions: MailTools = { roles };
    if (reply && replies?.length) {
      const schema = replyMessageSchema(replies);
      actions.replies = replies;
      actions.reply = terminal(
        replyMessageName,
        (draft) => reply(schema.parse(draft)),
        'game-mail-unavailable',
      );
    }
    if (spare > 0) {
      if (colleagues) actions.colleagues = mailQuery(listColleaguesName, 'colleagues', colleagues);
      if (workload) actions.workload = mailQuery(checkWorkloadName, 'workload', workload);
    }
    if (shared > 0 && send && roles.length) {
      const schema = sendMessageSchema(roles, proposal);
      actions.proposal = proposal === true;
      actions.send = terminal(
        sendMessageName,
        (draft) => send(schema.parse(draft)),
        'game-mail-unavailable',
      );
    }
    if (actions.send || actions.reply || actions.colleagues || actions.workload)
      tools.mail = actions;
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
