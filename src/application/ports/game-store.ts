/** 游戏中心对局存储。所有内置游戏共用，规则状态以 JSON 快照保存。 */

export type GameMatchStatus = 'active' | 'paused' | 'finished' | 'abandoned' | 'incompatible';
export type GameActor = 'user' | 'character' | 'system';
export type GameModelPurpose = string;
export type GameChatStatus = 'shown' | 'hidden-answer' | 'dropped-pace' | 'dropped-blocked';

export interface GameSeatRecord {
  seatId: string;
  position: number;
  kind: 'user' | 'character';
  characterId?: string;
  characterRevision?: number;
  displayName: string;
}

export interface GameMatchRecord {
  matchId: string;
  game: string;
  ruleVersion: number;
  status: GameMatchStatus;
  options: unknown;
  sequence: number;
  state: unknown;
  result: unknown;
  createdAt: number;
  updatedAt: number;
  seats: GameSeatRecord[];
  modelCalls: number;
}

export interface CreateGameMatchInput {
  matchId: string;
  game: string;
  ruleVersion: number;
  options: unknown;
  state: unknown;
  seats: GameSeatRecord[];
  now: number;
}

export interface CommitGameActionInput {
  matchId: string;
  /** 提交前读到的序号；与库里不一致时拒绝。 */
  expectedSequence: number;
  seatId: string | null;
  actor: GameActor;
  action: unknown;
  events: unknown;
  clientActionId: string | null;
  state: unknown;
  status: GameMatchStatus;
  result?: unknown;
  now: number;
}

export type CommitGameActionResult =
  | { ok: true; sequence: number }
  | { ok: false; reason: 'missing' | 'conflict'; sequence: number }
  /** 同一 clientActionId 已提交过：返回第一次的序号和事件，不重复执行。 */
  | { ok: false; reason: 'duplicate'; sequence: number; events: unknown };

export interface GameAssetRecord {
  round: number;
  kind: string;
  segment: number;
  data: unknown;
}

export interface DrawGuessWordBankWord {
  answer: string;
  category: string;
  difficulty: 1 | 2 | 3;
  aliases: string[];
}

export interface DrawGuessWordBankRecord {
  bankId: string;
  name: string;
  prompt: string;
  words: DrawGuessWordBankWord[];
  wordCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface CreateDrawGuessWordBankInput {
  bankId: string;
  name: string;
  prompt: string;
  words: DrawGuessWordBankWord[];
  now: number;
}

export interface UndercoverWordBankPair {
  id: string;
  words: readonly [string, string];
  category: string;
  difficulty: 1 | 2 | 3;
}

export interface UndercoverWordBankRecord {
  bankId: string;
  name: string;
  prompt: string;
  pairs: UndercoverWordBankPair[];
  pairCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface CreateUndercoverWordBankInput {
  bankId: string;
  name: string;
  prompt: string;
  pairs: UndercoverWordBankPair[];
  now: number;
}

export interface SyncGameStore {
  createGameMatch(input: CreateGameMatchInput): void;
  getGameMatch(matchId: string): GameMatchRecord | null;
  listGameMatches(input: { game: string; limit: number }): GameMatchRecord[];
  commitGameAction(input: CommitGameActionInput): CommitGameActionResult;
  /** 这个 clientActionId 是否已经提交过；返回当时的序号。 */
  findGameAction(input: { matchId: string; clientActionId: string }): number | null;
  deleteGameMatch(matchId: string): void;
  putGameAsset(input: GameAssetRecord & { matchId: string; now: number }): void;
  listGameAssets(matchId: string): GameAssetRecord[];
  beginGameModelCall(input: {
    callId: string;
    matchId: string;
    round: number;
    seatId: string;
    purpose: GameModelPurpose;
    now: number;
  }): void;
  settleGameModelCall(input: {
    callId: string;
    status: 'settled' | 'failed';
    usage?: unknown;
    errorCode?: string;
    now: number;
  }): void;
  addGameChat(input: {
    messageId: string;
    matchId: string;
    round: number;
    seatId: string;
    content: string;
    status: GameChatStatus;
    now: number;
  }): void;
  /** 启动时调用：进行中的对局列出来交给服务暂停；已发出但没有结果的调用标为未知。 */
  recoverGameMatches(): { matchIds: string[]; unknownCalls: number };
  createDrawGuessWordBank(input: CreateDrawGuessWordBankInput): void;
  getDrawGuessWordBank(bankId: string): DrawGuessWordBankRecord | null;
  listDrawGuessWordBanks(): DrawGuessWordBankRecord[];
  deleteDrawGuessWordBank(bankId: string): boolean;
  createUndercoverWordBank(input: CreateUndercoverWordBankInput): void;
  getUndercoverWordBank(bankId: string): UndercoverWordBankRecord | null;
  listUndercoverWordBanks(): UndercoverWordBankRecord[];
  deleteUndercoverWordBank(bankId: string): boolean;
}

export type GameStore = {
  [K in keyof SyncGameStore]: (
    ...args: Parameters<SyncGameStore[K]>
  ) => Promise<ReturnType<SyncGameStore[K]>>;
};
