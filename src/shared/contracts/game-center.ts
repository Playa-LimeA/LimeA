import { z } from 'zod';
import { canvasDocumentSchema } from '../canvas.ts';
import type { MatchSummary, MatchView } from '../games/draw-guess/view.ts';
import type { UndercoverMatchSummary, UndercoverMatchView } from '../games/undercover/view.ts';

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

/** 看图截图：512 × 384 的 PNG，不超过 512 KB（base64 约 700 KB）。 */
export const SNAPSHOT_WIDTH = 512;
export const SNAPSHOT_HEIGHT = 384;
export const SNAPSHOT_MAX_BYTES = 512 * 1024;
const pngDataUrl = z
  .string()
  .max(Math.ceil((SNAPSHOT_MAX_BYTES * 4) / 3) + 32)
  .regex(/^data:image\/png;base64,[A-Za-z0-9+/=]+$/);

export const drawGuessRequestSchema = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('list-matches') }),
  z.strictObject({
    op: z.literal('create-match'),
    characterIds: z.array(characterId).min(1).max(5),
    drawsEach: z.union([z.literal(1), z.literal(2)]),
    banter,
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
    round: z.number().int().min(0).max(64),
    document: canvasDocumentSchema,
  }),
  z.strictObject({
    op: z.literal('snapshot'),
    matchId,
    requestId: z.string().regex(/^[a-z0-9:_-]{1,64}$/),
    image: pngDataUrl,
  }),
]);
export type DrawGuessRequest = z.infer<typeof drawGuessRequestSchema>;

export const undercoverRequestSchema = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('list-matches') }),
  z.strictObject({
    op: z.literal('create-match'),
    characterIds: z.array(characterId).min(3).max(7),
    games: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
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
]);
export type UndercoverRequest = z.infer<typeof undercoverRequestSchema>;

const sharedRequestSchema = z.discriminatedUnion('op', [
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
]);

const gameRequestSchema = z.discriminatedUnion('game', [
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
]);

export const gameCenterRequestSchema = z.union([sharedRequestSchema, gameRequestSchema]);

export type GameCenterRequest = z.infer<typeof gameCenterRequestSchema>;

export interface GameCharacterOption {
  characterId: string;
  name: string;
  description: string;
  /** PNG data URL；没有头像时为空。 */
  avatar: string | null;
}

/** 用户自己的昵称和头像，只给游戏中心展示用。 */
export interface GameUserIdentity {
  nickname: string;
  avatar: string | null;
}

export type GameMatchSummary = MatchSummary | UndercoverMatchSummary;

/** 主屏小组件：最近一局没下完的对局，以及一起玩过的角色。 */
export interface GameHomeSummary {
  resume: (GameMatchSummary & { game: 'draw-guess' | 'undercover' }) | null;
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

export type GameCenterResponse =
  | { op: 'list-characters'; characters: GameCharacterOption[] }
  | { op: 'user-identity'; user: GameUserIdentity }
  | ({ op: 'home-summary' } & GameHomeSummary)
  | ({ op: 'character-models' } & GameCharacterModels)
  | { op: 'describe-model'; model: GameModelInfo | null }
  | { op: 'list-matches'; game: 'draw-guess'; matches: MatchSummary[] }
  | { op: 'list-matches'; game: 'undercover'; matches: UndercoverMatchSummary[] }
  | { op: 'match'; game: 'draw-guess'; view: MatchView }
  | { op: 'match'; game: 'undercover'; view: UndercoverMatchView }
  | { op: 'deleted' }
  | { op: 'accepted'; game: 'draw-guess'; view: MatchView }
  | { op: 'accepted'; game: 'undercover'; view: UndercoverMatchView };

export type GameCenterEvent =
  | { type: 'match'; game: 'draw-guess'; view: MatchView }
  | { type: 'match'; game: 'undercover'; view: UndercoverMatchView };

export const GAME_CENTER_ERRORS = [
  'game-invalid-request',
  'game-not-found',
  'game-not-active',
  'game-conflict',
  'game-model-unavailable',
  'game-model-no-vision',
  'game-character-missing',
  'game-own-word',
  'game-rule',
  'game-operation-failed',
] as const;
export type GameCenterErrorCode = (typeof GAME_CENTER_ERRORS)[number];
