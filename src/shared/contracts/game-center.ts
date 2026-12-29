import { z } from 'zod';
import { deckRequest, type SavedDeck } from '../games/ai-wars/decks.ts';
import { packKeys, packChunkSize, type PackStatus } from '../games/optional-packs.ts';
import type { CharacterMarketSource } from './character-market.ts';
import {
  worldRequestSchema,
  type WorldSummary,
  type WorldView,
} from '../games/limea-world/world.ts';
import { canvasDocumentSchema } from '../canvas.ts';
import { MAX_CHARACTERS, MAX_SEATS } from '../games/draw-guess/seats.ts';
import type {
  DrawGuessWordBankSummary,
  MatchSummary,
  MatchView,
} from '../games/draw-guess/view.ts';
import type {
  UndercoverMatchSummary,
  UndercoverMatchView,
  UndercoverWordBankSummary,
} from '../games/undercover/view.ts';
import type { WerewolfSummary, WerewolfView } from '../games/werewolf/view.ts';
import type { BluffMatchSummary, BluffMatchView } from '../games/bluff-tavern/view.ts';
import type {
  MysteryCatalogItem,
  MysteryLineView,
  MysteryMatchSummary,
  MysteryMatchView,
  MysteryReview,
  MysteryScriptDetail,
  MysteryScriptSummary,
} from '../games/mystery-script/view.ts';

/** 游戏中心窗口与后台之间的请求。每项都用 zod 校验，主进程只转发校验通过的请求。 */

const matchId = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/);
const clientActionId = z.string().regex(/^[a-zA-Z0-9_-]{8,64}$/);
const modelSelection = z.strictObject({
  profileId: z.string().min(1).max(128),
  offeringId: z.string().min(1).max(256),
});
export type GameModelSelection = z.infer<typeof modelSelection>;
const characterId = z.string().min(1).max(128);

const banter = z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]);
const wordBankId = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/);
const drawGuessRoundSeconds = z.union([
  z.literal(60),
  z.literal(90),
  z.literal(120),
  z.literal(180),
]);

/** 看图截图：512 × 384 的 PNG，不超过 512 KB（base64 约 700 KB）。 */
export const SNAPSHOT_WIDTH = 512;
export const SNAPSHOT_HEIGHT = 384;
export const SNAPSHOT_MAX_BYTES = 512 * 1024;
const pngDataUrl = z
  .string()
  .max(Math.ceil((SNAPSHOT_MAX_BYTES * 4) / 3) + 32)
  .regex(/^data:image\/png;base64,[A-Za-z0-9+/=]+$/);

/** 存画也用接龙棒号，每条链至多经过所有座位一次，编号从 0 开始。 */
const drawGuessStep = z
  .number()
  .int()
  .min(0)
  .max(MAX_SEATS * MAX_SEATS - 1);

export const drawGuessRequestSchema = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('list-matches') }),
  z.strictObject({
    op: z.literal('create-match'),
    characterIds: z.array(characterId).min(1).max(MAX_CHARACTERS),
    /** 经典模式是每人画几次，接龙模式是接龙圈数。 */
    drawsEach: z.union([z.literal(1), z.literal(2)]),
    /** 玩法模式；不传按经典。 */
    mode: z.union([z.literal('classic'), z.literal('chain')]).optional(),
    banter,
    /** 单轮作画时长（秒）；不传默认 90。 */
    roundSeconds: drawGuessRoundSeconds.optional(),
    /** 选用的主题题库编号；不传或为空时使用内置词库。 */
    wordBankId: wordBankId.nullable().optional(),
    /** 由主进程按用户资料填入，界面传来的值会被覆盖。 */
    userName: z.string().max(64).optional(),
    /** 由主进程按游戏中心的角色模型设置填入，界面传来的值会被覆盖。 */
    models: z.record(characterId, modelSelection).optional(),
  }),
  z.strictObject({ op: z.literal('list-word-banks') }),
  z.strictObject({
    op: z.literal('generate-word-bank'),
    prompt: z.string().trim().min(1).max(300),
  }),
  z.strictObject({ op: z.literal('delete-word-bank'), bankId: wordBankId }),
  z.strictObject({ op: z.literal('get-match'), matchId }),
  z.strictObject({ op: z.literal('pause'), matchId }),
  z.strictObject({ op: z.literal('resume'), matchId }),
  z.strictObject({ op: z.literal('abandon'), matchId }),
  z.strictObject({ op: z.literal('delete-match'), matchId }),
  z.strictObject({ op: z.literal('tick'), matchId }),
  z.strictObject({
    op: z.literal('choose-word'),
    matchId,
    choice: z.number().int().min(0).max(2),
    clientActionId,
  }),
  z.strictObject({
    op: z.literal('guess'),
    matchId,
    text: z.string().min(1).max(20),
    clientActionId,
  }),
  z.strictObject({
    op: z.literal('chat'),
    matchId,
    text: z.string().min(1).max(40),
    clientActionId,
  }),
  z.strictObject({ op: z.literal('set-banter'), matchId, banter }),
  z.strictObject({
    op: z.literal('save-drawing'),
    matchId,
    round: drawGuessStep,
    document: canvasDocumentSchema,
  }),
  z.strictObject({
    op: z.literal('snapshot'),
    matchId,
    requestId: z.string().regex(/^[a-z0-9:_-]{1,64}$/),
    image: pngDataUrl,
  }),
  /** 接龙：这一棒画好了，提前交。 */
  z.strictObject({
    op: z.literal('submit-drawing'),
    matchId,
    step: drawGuessStep,
    clientActionId,
  }),
  /** 接龙：用户的猜棒已经渲染出输入框，可以开始倒计时。 */
  z.strictObject({
    op: z.literal('turn-shown'),
    matchId,
    step: drawGuessStep,
  }),
  /** 接龙：用户给某一棒的画点赞。 */
  z.strictObject({
    op: z.literal('vote'),
    matchId,
    step: drawGuessStep,
    clientActionId,
  }),
  /** 接龙：走查推进到第几步。 */
  z.strictObject({
    op: z.literal('reveal-step'),
    matchId,
    at: z.number().int().min(0).max(128),
  }),
]);
export type DrawGuessRequest = z.infer<typeof drawGuessRequestSchema>;

export const undercoverRequestSchema = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('list-matches') }),
  z.strictObject({
    op: z.literal('create-match'),
    characterIds: z.array(characterId).min(3).max(7),
    games: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
    /** 选用的主题词对库编号；不传或为空时使用内置词对库。 */
    wordBankId: wordBankId.nullable().optional(),
    /** 由主进程按用户资料填入，界面传来的值会被覆盖。 */
    userName: z.string().max(64).optional(),
    /** 由主进程按游戏中心的角色模型设置填入，界面传来的值会被覆盖。 */
    models: z.record(characterId, modelSelection).optional(),
  }),
  z.strictObject({ op: z.literal('list-word-banks') }),
  z.strictObject({
    op: z.literal('generate-word-bank'),
    prompt: z.string().trim().min(1).max(300),
  }),
  z.strictObject({ op: z.literal('delete-word-bank'), bankId: wordBankId }),
  z.strictObject({ op: z.literal('get-match'), matchId }),
  z.strictObject({ op: z.literal('pause'), matchId }),
  z.strictObject({ op: z.literal('resume'), matchId }),
  z.strictObject({ op: z.literal('abandon'), matchId }),
  z.strictObject({ op: z.literal('delete-match'), matchId }),
  z.strictObject({ op: z.literal('tick'), matchId }),
  z.strictObject({
    op: z.literal('turn-shown'),
    matchId,
    turnId: z.number().int().positive(),
  }),
  z.strictObject({
    op: z.literal('submit-text'),
    matchId,
    text: z.string().max(200).nullable(),
    clientActionId,
  }),
  z.strictObject({
    op: z.literal('vote'),
    matchId,
    target: z.string().min(1).max(128).nullable(),
    clientActionId,
  }),
  z.strictObject({
    op: z.literal('next-game'),
    matchId,
    clientActionId,
  }),
  /** 朗读这一局记录里的一条角色台词。文本和音色都由后台从对局状态和角色绑定里取。 */
  z.strictObject({
    op: z.literal('speak'),
    matchId,
    entryId: z.number().int().positive(),
  }),
]);
export type UndercoverRequest = z.infer<typeof undercoverRequestSchema>;

const werewolfDecision = z.union([
  z.strictObject({ kind: z.enum(['next', 'save', 'skip']) }),
  z.strictObject({ kind: z.literal('select'), target: z.number().int().min(1).max(8) }),
  z.strictObject({ kind: z.literal('say'), text: z.string().trim().min(1).max(200) }),
]);
export type WerewolfDecision = z.infer<typeof werewolfDecision>;
const werewolfRequest = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('list-matches') }),
  z.strictObject({
    op: z.literal('create-match'),
    characterIds: z.array(characterId).min(5).max(7),
    userName: z.string().max(64).optional(),
    models: z.record(characterId, modelSelection).optional(),
  }),
  z.strictObject({ op: z.literal('get-match'), matchId }),
  z.strictObject({ op: z.literal('pause'), matchId }),
  z.strictObject({ op: z.literal('resume'), matchId }),
  z.strictObject({ op: z.literal('abandon'), matchId }),
  z.strictObject({
    op: z.literal('act'),
    matchId,
    turnId: z.number().int().positive(),
    decision: werewolfDecision,
    clientActionId,
  }),
]);
export type WerewolfRequest = z.infer<typeof werewolfRequest>;

/** 谎言监狱（游戏 ID 沿用立项名 bluff-tavern）的对局请求。 */
export const bluffTavernRequestSchema = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('list-matches') }),
  z.strictObject({
    op: z.literal('create-match'),
    characterIds: z.array(characterId).min(1).max(3),
    games: z.union([z.literal(1), z.literal(3), z.literal(5)]),
    /** 目前只有说谎牌模式；吹牛骰上线时再加 dice。 */
    mode: z.literal('cards'),
    /** 由主进程按用户资料填入，界面传来的值会被覆盖。 */
    userName: z.string().max(64).optional(),
    /** 由主进程按游戏中心的角色模型设置填入，界面传来的值会被覆盖。 */
    models: z.record(characterId, modelSelection).optional(),
  }),
  z.strictObject({ op: z.literal('get-match'), matchId }),
  z.strictObject({ op: z.literal('pause'), matchId }),
  z.strictObject({ op: z.literal('resume'), matchId }),
  z.strictObject({ op: z.literal('abandon'), matchId }),
  z.strictObject({ op: z.literal('delete-match'), matchId }),
  z.strictObject({ op: z.literal('tick'), matchId }),
  z.strictObject({
    op: z.literal('turn-shown'),
    matchId,
    turnId: z.number().int().positive(),
  }),
  /** 界面播完这一次翻牌后上报，后台才开下一轮或进入结算。 */
  z.strictObject({
    op: z.literal('reveal-shown'),
    matchId,
    revealId: z.number().int().positive(),
  }),
  z.strictObject({
    op: z.literal('play'),
    matchId,
    cards: z
      .array(z.string().regex(/^[a-z0-9]{4}$/))
      .min(1)
      .max(3),
    clientActionId,
  }),
  z.strictObject({ op: z.literal('challenge'), matchId, clientActionId }),
  z.strictObject({ op: z.literal('next-game'), matchId, clientActionId }),
  /** 朗读本局的一条角色台词，文本和音色都由后台决定。 */
  z.strictObject({
    op: z.literal('speak'),
    matchId,
    entryId: z.number().int().positive(),
  }),
]);
export type BluffTavernRequest = z.infer<typeof bluffTavernRequestSchema>;

const scriptId = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,127}$/);
const scriptDigest = z.string().regex(/^[0-9a-f]{64}$/);
const roleId = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/);

/** 剧本杀的请求：剧本库（已安装、在线目录、安装、导入、移除）和对局。 */
export const mysteryScriptRequestSchema = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('list-scripts') }),
  z.strictObject({ op: z.literal('script-detail'), scriptId, digest: scriptDigest }),
  z.strictObject({ op: z.literal('catalog') }),
  z.strictObject({ op: z.literal('catalog-cover'), scriptId, sha256: scriptDigest }),
  z.strictObject({ op: z.literal('install-script'), scriptId, sha256: scriptDigest }),
  /** 窗口发来时不能带路径：主进程打开文件选择框后填入 path。 */
  z.strictObject({ op: z.literal('import-script'), path: z.string().min(1).max(4096).optional() }),
  z.strictObject({ op: z.literal('remove-script'), scriptId }),
  z.strictObject({ op: z.literal('narrator-voices') }),
  z.strictObject({ op: z.literal('list-matches') }),
  z.strictObject({
    op: z.literal('create-match'),
    scriptId,
    digest: scriptDigest,
    userRole: roleId,
    /** 人物 → 演这个人物的角色。 */
    cast: z.record(roleId, characterId),
    userName: z.string().max(64).optional(),
    models: z.record(characterId, modelSelection).optional(),
    /** 由主进程按游戏中心设置填入。 */
    narratorProfileId: z.string().min(1).max(128).nullable().optional(),
  }),
  z.strictObject({ op: z.literal('get-match'), matchId }),
  z.strictObject({ op: z.literal('pause'), matchId }),
  z.strictObject({ op: z.literal('resume'), matchId }),
  z.strictObject({ op: z.literal('abandon'), matchId }),
  z.strictObject({ op: z.literal('delete-match'), matchId }),
  z.strictObject({ op: z.literal('advance'), matchId, clientActionId }),
  z.strictObject({
    op: z.literal('say'),
    matchId,
    text: z.string().trim().min(1).max(300),
    to: roleId.nullable(),
    clientActionId,
  }),
  z.strictObject({ op: z.literal('pass'), matchId, clientActionId }),
  z.strictObject({
    op: z.literal('next'),
    matchId,
    lineNo: z.number().int().min(1),
    clientActionId,
  }),
  z.strictObject({
    op: z.literal('choose-group'),
    matchId,
    group: z.number().int().min(0).max(3),
    clientActionId,
  }),
  z.strictObject({
    op: z.literal('report'),
    matchId,
    text: z.string().max(300).nullable(),
    clientActionId,
  }),
  z.strictObject({
    op: z.literal('choose'),
    matchId,
    option: roleId,
    note: z.string().max(120),
    clientActionId,
  }),
  z.strictObject({
    op: z.literal('lines'),
    matchId,
    afterLineNo: z.number().int().min(0),
    limit: z.number().int().min(1).max(200),
  }),
  z.strictObject({ op: z.literal('review'), matchId }),
  z.strictObject({ op: z.literal('speak'), matchId, lineNo: z.number().int().positive() }),
]);
export type MysteryScriptRequest = z.infer<typeof mysteryScriptRequestSchema>;

const journeyRole = z.enum([
  'DeepSeek',
  'Claude',
  'GPT',
  'Gemini',
  'Grok',
  'Muse',
  'Qwen',
  'GLM',
  'Kimi',
  'Doubao',
  'MiMo',
  'MiniMax',
]);
const seatNumber = z.number().int().min(0).max(3);
const journeyDecisionSchema = z.strictObject({
  op: z.literal('journey-decision'),
  requestId: z.string().uuid(),
  selection: modelSelection,
  round: z.number().int().min(1).max(30),
  limit: z.union([z.literal(10), z.literal(20), z.literal(30)]),
  seat: z.number().int().min(1).max(3),
  players: z
    .array(
      z.strictObject({
        name: journeyRole,
        position: z.number().int().min(1).max(88),
        balance: z.number().int().min(0).max(10000),
        power: z.number().int().min(0).max(20000),
        gear: z.array(z.string().max(40)).max(2),
        nodes: z.number().int().min(0).max(52),
      }),
    )
    .length(4),
  ahead: z.array(z.string().max(90)).length(6),
  events: z.array(z.string().max(140)).max(4),
  effects: z.array(z.string().max(60)).max(20),
  question: z.string().min(1).max(200),
  choices: z.array(z.string().min(1).max(220)).min(2).max(88),
  talk: z.boolean(),
  chat: z.array(z.strictObject({ seat: seatNumber, text: z.string().min(1).max(80) })).max(6),
});
export type JourneyDecision = z.infer<typeof journeyDecisionSchema>;

// The engine has already settled this turn. A comment has no action or selectable options.
const journeyCommentSchema = journeyDecisionSchema
  .pick({
    requestId: true,
    selection: true,
    seat: true,
    round: true,
    limit: true,
    players: true,
    events: true,
    chat: true,
  })
  .extend({
    op: z.literal('journey-comment'),
    rank: z.number().int().min(1).max(4),
    outcome: z.string().min(1).max(520),
  });
export type JourneyComment = z.infer<typeof journeyCommentSchema>;
const packKey = z.enum(packKeys);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const sharedRequestSchema = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('ai-wars-decks'), input: deckRequest }),
  z.strictObject({ op: z.literal('game-pack-source') }),
  z.strictObject({
    op: z.literal('game-pack-manage'),
    pack: packKey,
    action: z.enum(['status', 'choose', 'discard', 'remove', 'verify']),
  }),
  z.strictObject({
    op: z.literal('game-pack-download'),
    pack: packKey,
    requestId: z.string().uuid(),
  }),
  z.strictObject({
    op: z.literal('game-pack-cancel'),
    requestId: z.string().uuid(),
    keep: z.boolean(),
  }),
  z.strictObject({
    op: z.literal('game-pack-read'),
    pack: packKey,
    hash,
    offset: z.number().int().nonnegative(),
    length: z.number().int().positive().max(packChunkSize),
  }),
  z.strictObject({
    op: z.literal('game-pack-import'),
    pack: packKey,
    hash,
    offset: z.number().int().nonnegative(),
    bytes: z
      .instanceof(ArrayBuffer)
      .refine((b) => b.byteLength > 0 && b.byteLength <= packChunkSize),
  }),
  journeyDecisionSchema,
  journeyCommentSchema,
  z.strictObject({ op: z.literal('journey-cancel'), requestId: z.string().uuid() }),
  z.strictObject({ op: z.literal('list-characters') }),
  z.strictObject({ op: z.literal('user-identity') }),
  z.strictObject({ op: z.literal('home-summary') }),
  z.strictObject({ op: z.literal('character-models') }),
  z.strictObject({
    op: z.literal('set-character-model'),
    characterId,
    selection: modelSelection.nullable(),
  }),
  z.strictObject({ op: z.literal('describe-model') }),
  /** 剧本杀旁白音色：主进程保存，开局时填进对局；null 表示不朗读旁白。 */
  z.strictObject({
    op: z.literal('set-narrator-voice'),
    profileId: z.string().min(1).max(128).nullable(),
  }),
  /** 游戏中心角色列表里每位角色绑定的音色名，以及语音功能是否开启。 */
  z.strictObject({ op: z.literal('speech-voices') }),
  /** 停止、取回只接受后台为游戏中心生成的请求编号。 */
  z.strictObject({ op: z.literal('stop-speech'), requestId: z.string().uuid() }),
  z.strictObject({ op: z.literal('speech-audio'), requestId: z.string().uuid() }),
]);

const gameRequestSchema = z.discriminatedUnion('game', [
  z.strictObject({
    op: z.literal('game'),
    game: z.literal('werewolf'),
    input: werewolfRequest,
  }),
  z.strictObject({
    op: z.literal('game'),
    game: z.literal('limea-world'),
    input: worldRequestSchema,
  }),
  z.strictObject({
    op: z.literal('game'),
    game: z.literal('draw-guess'),
    input: drawGuessRequestSchema,
  }),
  z.strictObject({
    op: z.literal('game'),
    game: z.literal('undercover'),
    input: undercoverRequestSchema,
  }),
  z.strictObject({
    op: z.literal('game'),
    game: z.literal('bluff-tavern'),
    input: bluffTavernRequestSchema,
  }),
  z.strictObject({
    op: z.literal('game'),
    game: z.literal('mystery-script'),
    input: mysteryScriptRequestSchema,
  }),
]);

export const gameCenterRequestSchema = z.union([sharedRequestSchema, gameRequestSchema]);

export type GameCenterRequest = z.infer<typeof gameCenterRequestSchema>;

export interface GameCharacterOption {
  characterId: string;
  name: string;
  description: string;
  /** PNG data URL；没有头像时为空。 */
  avatar: string | null;
  /** 角色卡的 3:4 封面（立绘），WebP data URL；没有封面时为空。 */
  portrait: string | null;
}

/** 用户自己的昵称和头像，只给游戏中心展示用。 */
export interface GameUserIdentity {
  nickname: string;
  avatar: string | null;
  /** 用户在“我的信息”里设置的 3:4 立绘封面，WebP data URL；没有时为空。 */
  portrait: string | null;
}

export type GameMatchSummary =
  | MatchSummary
  | UndercoverMatchSummary
  | WerewolfSummary
  | BluffMatchSummary
  | MysteryMatchSummary
  | WorldSummary;

/** 主屏小组件：最近一局没下完的对局，以及一起玩过的角色。 */
export interface GameHomeSummary {
  resume:
    | (GameMatchSummary & {
        game:
          | 'draw-guess'
          | 'undercover'
          | 'werewolf'
          | 'bluff-tavern'
          | 'mystery-script'
          | 'limea-world';
      })
    | null;
  companions: { characterId: string; name: string; avatar: string | null; matches: number }[];
  /** 一起玩过的角色总数（companions 只列最近的几位）。 */
  companionCount: number;
}

/** 一个模型档案里可以用于游戏的模型。只含名称和能力，不含连接信息。 */
export interface GameModelProfileOption {
  profileId: string;
  name: string;
  models: { offeringId: string; label: string; imageInput: boolean }[];
}

export interface GameCharacterModels {
  profiles: GameModelProfileOption[];
  /** 角色 → 指定的档案和模型；没有的角色用当前聊天模型。 */
  assignments: Record<string, GameModelSelection>;
  /** 当前聊天模型。 */
  fallback: GameModelInfo | null;
}

export interface GameModelInfo {
  label: string;
  imageInput: boolean;
}

export type JourneyDecisionFailure =
  | 'unavailable'
  | 'idle-timeout'
  | 'deadline'
  | 'invalid-result'
  | 'output-limit'
  | 'interrupted'
  | 'request-failed';

export type GameCenterResponse =
  | { op: 'ai-wars-decks'; decks: SavedDeck[] }
  | { op: 'ai-wars-saved'; deck: SavedDeck }
  | { op: 'ai-wars-deleted' }
  | { op: 'ai-wars-conflict' }
  | { op: 'game-pack-source'; source: CharacterMarketSource }
  | { op: 'game-pack-manage'; status: PackStatus; valid?: boolean }
  | { op: 'game-pack-download'; result: 'installed' | 'paused' | 'cancelled' | 'failed' | 'space' }
  | { op: 'game-pack-import'; done: boolean }
  | { op: 'game-pack-read'; bytes: ArrayBuffer }
  | { op: 'game-pack-cancel' }
  | { op: 'journey-decision-failed'; requestId: string; reason: JourneyDecisionFailure }
  | { op: 'journey-decision'; requestId: string; choice: number; say: string }
  | { op: 'journey-comment'; requestId: string; say: string }
  | { op: 'journey-cancelled' }
  | { op: 'list-matches'; game: 'limea-world'; matches: WorldSummary[] }
  | { op: 'match'; game: 'limea-world'; view: WorldView }
  | { op: 'list-characters'; characters: GameCharacterOption[] }
  | { op: 'user-identity'; user: GameUserIdentity }
  | ({ op: 'home-summary' } & GameHomeSummary)
  | ({ op: 'character-models' } & GameCharacterModels)
  | { op: 'describe-model'; model: GameModelInfo | null }
  | { op: 'list-matches'; game: 'draw-guess'; matches: MatchSummary[] }
  | { op: 'list-matches'; game: 'undercover'; matches: UndercoverMatchSummary[] }
  | { op: 'list-matches'; game: 'werewolf'; matches: WerewolfSummary[] }
  | { op: 'match'; game: 'werewolf'; view: WerewolfView }
  | { op: 'list-matches'; game: 'bluff-tavern'; matches: BluffMatchSummary[] }
  | { op: 'word-banks'; game: 'draw-guess'; banks: DrawGuessWordBankSummary[] }
  | { op: 'word-bank'; game: 'draw-guess'; bank: DrawGuessWordBankSummary }
  | { op: 'word-banks'; game: 'undercover'; banks: UndercoverWordBankSummary[] }
  | { op: 'word-bank'; game: 'undercover'; bank: UndercoverWordBankSummary }
  | { op: 'match'; game: 'draw-guess'; view: MatchView }
  | { op: 'match'; game: 'undercover'; view: UndercoverMatchView }
  | { op: 'match'; game: 'bluff-tavern'; view: BluffMatchView }
  | { op: 'list-matches'; game: 'mystery-script'; matches: MysteryMatchSummary[] }
  | { op: 'match'; game: 'mystery-script'; view: MysteryMatchView }
  | { op: 'mystery-scripts'; scripts: MysteryScriptSummary[] }
  | { op: 'mystery-script'; script: MysteryScriptDetail }
  | { op: 'mystery-catalog'; items: MysteryCatalogItem[] }
  | { op: 'mystery-cover'; dataUrl: string | null }
  | { op: 'mystery-lines'; lines: MysteryLineView[] }
  | { op: 'mystery-review'; review: MysteryReview }
  | {
      op: 'narrator-voices';
      enabled: boolean;
      profiles: { profileId: string; name: string }[];
      selected: string | null;
    }
  | { op: 'deleted' }
  | { op: 'speech-voices'; enabled: boolean; voices: Record<string, string | null> }
  | { op: 'speech-accepted'; requestId: string }
  | { op: 'speech-stopped' }
  | { op: 'speech-audio'; base64: string; format: 'mp3' | 'wav' }
  | { op: 'accepted'; game: 'draw-guess'; view: MatchView }
  | { op: 'accepted'; game: 'undercover'; view: UndercoverMatchView };

/** 游戏中心朗读请求的进度。不含缓存编号，音频按请求编号用 speech-audio 取回。 */
export type GameSpeechEvent =
  | { requestId: string; type: 'complete' }
  | { requestId: string; type: 'cancelled' }
  | { requestId: string; type: 'error'; code: string };

export type GameCenterEvent =
  | {
      type: 'game-pack-progress';
      requestId: string;
      source: CharacterMarketSource;
      received: number;
      checking: boolean;
    }
  | { type: 'game-pack-source'; source: CharacterMarketSource }
  | { type: 'match'; game: 'limea-world'; view: WorldView }
  | { type: 'match'; game: 'draw-guess'; view: MatchView }
  | { type: 'match'; game: 'undercover'; view: UndercoverMatchView }
  | { type: 'match'; game: 'werewolf'; view: WerewolfView }
  | { type: 'match'; game: 'bluff-tavern'; view: BluffMatchView }
  | { type: 'match'; game: 'mystery-script'; view: MysteryMatchView }
  | { type: 'speech'; event: GameSpeechEvent };

export const GAME_CENTER_ERRORS = [
  'game-invalid-request',
  'game-not-found',
  'game-not-active',
  'game-conflict',
  'game-model-unavailable',
  'game-model-no-vision',
  'game-character-missing',
  'game-own-word',
  'game-speech-unavailable',
  'game-speech-no-voice',
  'game-speech-busy',
  'game-speech-failed',
  'game-word-bank-busy',
  'game-word-bank-insufficient',
  'game-word-bank-limit',
  'game-word-bank-failed',
  'game-rule',
  'game-script-invalid',
  'game-script-needs-newer-app',
  'game-script-busy',
  'game-script-in-use',
  'game-script-unavailable',
  'game-script-download-failed',
  'game-operation-failed',
] as const;
export type GameCenterErrorCode = (typeof GAME_CENTER_ERRORS)[number];
