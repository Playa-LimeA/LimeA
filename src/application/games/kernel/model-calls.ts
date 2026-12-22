import type { WebLookup, WebQuery } from '../../../shared/games/limea-world/chat-web.ts';
import { randomUUID } from 'node:crypto';
import type { GameMatchRecord, GameModelPurpose, GameStore } from '../../ports/game-store.ts';
import type { ReplyTable } from '../../../shared/games/reply-table.ts';
import type { ChatPost, ListAssets } from '../../../shared/games/limea-world/chat-post.ts';
import type {
  ChatDecision,
  ChatProposal,
  ChatRevision,
} from '../../../shared/games/limea-world/chat-proposal.ts';
import type {
  GameCenterErrorCode,
  GameCharacterOption,
  GameModelInfo,
  GameModelSelection,
} from '../../../shared/contracts/game-center.ts';

/** 游戏中心共用的错误类型、角色模型调用和错误码整理。 */

export class GameCenterError extends Error {
  readonly code: GameCenterErrorCode;

  constructor(code: GameCenterErrorCode) {
    super(code);
    this.code = code;
  }
}

export interface GameCharacterPersona {
  characterId: string;
  revision: number;
  name: string;
}

/** 角色库的只读视图。 */
export interface GameCharacterSource {
  list(): Promise<(GameCharacterOption & { revision: number })[]>;
}

/** 模型调用出口：用指定或默认模型发起一次结构化调用；传 character 时继承角色设定。 */
export interface GameModelGateway {
  /** 不传 selection 时描述当前聊天模型。 */
  describe(selection?: GameModelSelection, strict?: boolean): Promise<GameModelInfo | null>;
  request(input: {
    /** 缺省时不绑定角色人设，用于题库生成等非角色任务。 */
    character?: GameCharacterPersona;
    /** 开局时为这个座位固定的档案和模型；没有时用当前聊天模型。 */
    selection?: GameModelSelection;
    /** 明确指定的模型不可退回聊天模型。 */
    strictSelection?: boolean;
    singleAttempt?: boolean;
    /** 仅世界内的会议和私聊可用短文本答复。 */
    worldChat?: boolean;
    prompt: string;
    outputSchema: Record<string, unknown>;
    image?: { dataUrl: string; width: number; height: number };
    timeoutMs: number;
    /** 流式空闲时限；传了以后 timeoutMs 只是兜底总时限。 */
    idleTimeoutMs?: number;
    /** 推理档位：缺省用模型能选的最轻档；model-default 不传档位，由模型目录的默认档决定。 */
    reasoning?: GameReasoning;
    /** 只读预览角色回复的累计正文。纠正上一条结果时清空。 */
    onReplyPreview?: (text: string) => void;
    /** 表格校验通过后、生成正文前交接两步的调用记录。未提供时不可请求表格。 */
    beginTableReply?: (table: ReplyTable, usage?: unknown) => Promise<void>;
    /** 把唯一的终结型提案调用转换为角色答复，游戏在回合完成后才写入项目。 */
    submitProposal?: (input: ChatProposal) => unknown;
    reviseProposal?: (input: ChatRevision) => unknown;
    approveProposal?: (input: ChatDecision) => unknown;
    rejectProposal?: (input: ChatDecision) => unknown;
    /** 仅用于游戏内的公开资料，不调用外部搜索。 */
    web?: WebLookup<Promise<string>>;
    /** 查素材需要留出一次续答额度。发布只暂存本轮公开稿。 */
    listAssets?: (input: ListAssets, usage?: unknown) => Promise<string>;
    publishPost?: (input: ChatPost) => unknown;
    signal: AbortSignal;
  }): Promise<{ value: unknown; usage?: unknown }>;
}

export type GameReasoning = 'lightest' | 'model-default';

export interface SeatModelAssignment {
  selection?: GameModelSelection;
  label: string;
}

export interface ModelCallRuntime {
  id: string;
  record: GameMatchRecord;
  seatModels: Record<string, SeatModelAssignment>;
  modelCalls: number;
}

export function formatModelErrorCode(
  error: unknown,
  custom?: (error: unknown) => string | undefined,
): string {
  const mapped = custom?.(error);
  if (mapped) return mapped;
  if (error instanceof GameCenterError) return error.code;
  if (!(error instanceof Error)) return 'failed';
  if (error.name === 'AbortError') return 'aborted';
  // 内部错误码（如 private-model-output-limit）不含用户内容，可以原样记录。
  if (/^[a-z0-9-]{3,60}$/.test(error.message)) return error.message;
  return error.name.slice(0, 60) || 'failed';
}

/** 每个模型步骤先登记，再记结果。被中止或失败时抛出。 */
export async function callCharacterModel(
  deps: {
    store: GameStore;
    model: GameModelGateway;
    now: () => number;
    customErrorCode?: (error: unknown) => string | undefined;
  },
  runtime: ModelCallRuntime,
  input: {
    seat: string;
    purpose: GameModelPurpose;
    analysisModel?: GameModelSelection;
    round: number;
    prompt: string;
    schema: Record<string, unknown>;
    image?: { dataUrl: string; width: number; height: number };
    timeoutMs: number;
    idleTimeoutMs?: number;
    reasoning?: GameReasoning;
    onReplyPreview?: (text: string) => void;
    onReplyTable?: (table: ReplyTable) => void;
    submitProposal?: (input: ChatProposal) => unknown;
    reviseProposal?: (input: ChatRevision) => unknown;
    approveProposal?: (input: ChatDecision) => unknown;
    rejectProposal?: (input: ChatDecision) => unknown;
    web?: WebLookup<string>;
    listAssets?: (input: ListAssets) => string;
    publishPost?: (input: ChatPost) => unknown;
    signal: AbortSignal;
  },
): Promise<unknown> {
  const stored = runtime.record.seats.find((item) => item.seatId === input.seat);
  const directed = runtime.record.game === 'limea-world' && runtime.record.ruleVersion === 4;
  const analysis = directed && input.purpose.startsWith('analysis-');
  let character: GameCharacterPersona | undefined;
  if (analysis) {
    if (!input.analysisModel) throw new Error('game-model-unavailable');
  } else {
    if (stored?.kind !== 'character' || !stored.characterId || !stored.characterRevision)
      throw new Error('not-a-character');
    // 建站只借用该席位的模型配置，角色设定和私聊都不交给网站文案任务。
    if (!directed || input.purpose !== 'site-draft')
      character = {
        characterId: stored.characterId,
        revision: stored.characterRevision,
        name: stored.displayName,
      };
  }
  async function begin() {
    input.signal.throwIfAborted();
    const callId = randomUUID();
    await deps.store.beginGameModelCall({
      callId,
      matchId: runtime.id,
      round: input.round,
      seatId: input.seat,
      purpose: input.purpose,
      ...(directed
        ? { expected: { sequence: runtime.record.sequence, calls: runtime.modelCalls } }
        : {}),
      now: deps.now(),
    });
    runtime.modelCalls += 1;
    if (directed) {
      (runtime.record.modelCallGroups ??= []).push({
        purpose: input.purpose,
        round: input.round,
        calls: 1,
      });
    }
    return callId;
  }
  let callId: string | undefined = await begin();
  async function settle(usage: unknown) {
    if (!callId) throw new Error('game-model-call-inactive');
    await deps.store.settleGameModelCall({
      callId,
      status: 'settled',
      ...(usage !== undefined ? { usage } : {}),
      now: deps.now(),
    });
    callId = undefined;
  }
  // 续答期间不能重入。只有成功查过素材，才允许在第二步交稿。
  let phase: 'first' | 'after-assets' | 'after-search' | 'closed' = 'first';
  function receiveProposal<T>(receive: (input: T) => unknown) {
    return (draft: T) => {
      if (phase !== 'first') throw new Error('game-proposal-unavailable');
      input.signal.throwIfAborted();
      phase = 'closed';
      return receive(draft);
    };
  }
  async function continueReply(usage: unknown) {
    phase = 'closed';
    input.signal.throwIfAborted();
    await settle(usage);
    input.signal.throwIfAborted();
    callId = await begin();
    input.signal.throwIfAborted();
  }
  async function beginTableReply(table: ReplyTable, usage?: unknown) {
    if (phase !== 'first' || !input.onReplyTable) throw new Error('game-table-unavailable');
    await continueReply(usage);
    input.onReplyTable(table);
  }
  async function listAssets(query: ListAssets, usage?: unknown) {
    if (phase !== 'first' || !input.listAssets) throw new Error('game-assets-unavailable');
    input.signal.throwIfAborted();
    const assets = input.listAssets(query);
    await continueReply(usage);
    phase = 'after-assets';
    return assets;
  }
  async function lookup(query: WebQuery, usage?: unknown) {
    const site = 'domain' in query;
    if (!input.web || (phase !== 'first' && !(phase === 'after-search' && site)))
      throw new Error('game-search-unavailable');
    input.signal.throwIfAborted();
    const result = input.web.lookup(query);
    await continueReply(usage);
    if (!site && input.web.canReadAfterSearch) phase = 'after-search';
    return result;
  }
  function publishPost(draft: ChatPost) {
    if ((phase !== 'first' && phase !== 'after-assets') || !input.publishPost)
      throw new Error('game-post-unavailable');
    input.signal.throwIfAborted();
    phase = 'closed';
    return input.publishPost(draft);
  }
  try {
    input.signal.throwIfAborted();
    const selection = analysis ? input.analysisModel : runtime.seatModels[input.seat]?.selection;
    const worldChat = runtime.record.game === 'limea-world' && input.purpose === 'world-ask';
    const result = await deps.model.request({
      ...(character ? { character } : {}),
      ...(directed && selection ? { strictSelection: true } : {}),
      ...(directed ? { singleAttempt: true } : {}),
      ...(worldChat ? { worldChat: true } : {}),
      ...(selection ? { selection } : {}),
      prompt: input.prompt,
      outputSchema: input.schema,
      ...(input.image ? { image: input.image } : {}),
      timeoutMs: input.timeoutMs,
      ...(input.idleTimeoutMs !== undefined ? { idleTimeoutMs: input.idleTimeoutMs } : {}),
      ...(input.reasoning ? { reasoning: input.reasoning } : {}),
      ...(input.onReplyPreview ? { onReplyPreview: input.onReplyPreview } : {}),
      ...(worldChat && input.onReplyTable ? { beginTableReply } : {}),
      ...(worldChat && input.submitProposal
        ? { submitProposal: receiveProposal(input.submitProposal) }
        : {}),
      ...(worldChat && input.reviseProposal
        ? { reviseProposal: receiveProposal(input.reviseProposal) }
        : {}),
      ...(worldChat && input.approveProposal
        ? { approveProposal: receiveProposal(input.approveProposal) }
        : {}),
      ...(worldChat && input.rejectProposal
        ? { rejectProposal: receiveProposal(input.rejectProposal) }
        : {}),
      ...((worldChat || analysis) && input.web ? { web: { ...input.web, lookup } } : {}),
      ...(worldChat && input.listAssets ? { listAssets } : {}),
      ...(worldChat && input.publishPost ? { publishPost } : {}),
      signal: input.signal,
    });
    phase = 'closed';
    await settle(result.usage);
    return result.value;
  } catch (error) {
    phase = 'closed';
    if (!callId) throw error;
    await deps.store
      .settleGameModelCall({
        callId,
        status: 'failed',
        errorCode: formatModelErrorCode(error, deps.customErrorCode),
        now: deps.now(),
      })
      .catch(() => undefined);
    throw error;
  }
}
