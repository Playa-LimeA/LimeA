import { createReplySession, type ModelReplyTools, type ReplyHandlers } from './reply-tools.ts';
import { randomUUID } from 'node:crypto';
import type { GameMatchRecord, GameModelPurpose, GameStore } from '../../ports/game-store.ts';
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
  /** 算力之旅的回合短评。固定档案，只返回完整正文，不注册工具。 */
  journeyLine?(input: {
    selection: GameModelSelection;
    prompt: string;
    signal: AbortSignal;
    timeoutMs: number;
  }): Promise<string>;
  /** 不传 selection 时描述当前聊天模型。 */
  describe(selection?: GameModelSelection, strict?: boolean): Promise<GameModelInfo | null>;
  request(
    input: ModelReplyTools & {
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
      signal: AbortSignal;
    },
  ): Promise<{ value: unknown; usage?: unknown }>;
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
  input: ReplyHandlers & {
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
  async function continueReply(usage: unknown) {
    input.signal.throwIfAborted();
    await settle(usage);
    input.signal.throwIfAborted();
    callId = await begin();
    input.signal.throwIfAborted();
  }
  let reply: ReturnType<typeof createReplySession> | undefined;
  try {
    input.signal.throwIfAborted();
    const selection = analysis ? input.analysisModel : runtime.seatModels[input.seat]?.selection;
    const worldChat = runtime.record.game === 'limea-world' && input.purpose === 'world-ask';
    if (worldChat || analysis) {
      const { chatLoop: _chatLoop, ...legacy } = input;
      const handlers = analysis ? (input.web ? { web: input.web } : {}) : directed ? input : legacy;
      reply = createReplySession(handlers, input.signal, continueReply);
    }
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
      ...reply?.tools,
      signal: input.signal,
    });
    reply?.close();
    await settle(result.usage);
    return result.value;
  } catch (error) {
    reply?.close();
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
