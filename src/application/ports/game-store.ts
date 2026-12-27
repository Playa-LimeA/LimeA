/** 游戏中心对局存储。所有内置游戏共用，规则状态以 JSON 快照保存。 */
import type { SavedDeck } from '../../shared/games/ai-wars/decks.ts';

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
  /** 按实际发送记录重建各岗位额度，包括失败和中断的请求。 */
  modelCallGroups?: { purpose: string; round: number; calls: number }[];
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

/** 澄湾市场的一笔等额收支。流水编号在同一局内唯一，退款引用原流水。 */
export interface WorldTransfer {
  id: string;
  day: number;
  from: string;
  to: string;
  /** 正整数，单位为分。 */
  amount: number;
  kind: string;
  reference?: string;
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
  /** 剧本杀：和这次动作同一事务写入的发言行；序号冲突或重复提交时不写。 */
  mysteryLines?: MysteryLineInput[];
  /** 规则 2 的市场流水与对局快照、动作回执一起提交。 */
  worldTransfers?: WorldTransfer[];
  now: number;
}

export type MysteryLineKind = 'say' | 'report' | 'nudge' | 'narrate' | 'recite' | 'note';

export interface MysteryLineInput {
  lineNo: number;
  stepId: string;
  /** public 或 group:<组号>。 */
  scope: string;
  seatId: string | null;
  kind: MysteryLineKind;
  addressee: string | null;
  content: string;
  status: 'shown' | 'dropped';
}

export interface MysteryLineRecord extends MysteryLineInput {
  actionSequence: number;
  createdAt: number;
}

export interface MysteryScriptInstallRecord {
  scriptId: string;
  digest: string;
  version: string;
  format: number;
  source: 'builtin' | 'market' | 'import';
  title: string;
  broken: boolean;
  removedAt: number | null;
  installedAt: number;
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
  listAiWarsDecks(): SavedDeck[];
  saveAiWarsDeck(deck: SavedDeck): boolean;
  deleteAiWarsDeck(id: string, revision: number): boolean;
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
    expected?: { sequence: number; calls: number };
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
  /** 按 lineNo 升序读取一局的发言；可按环节过滤，按 lineNo 区间分页。 */
  listMysteryLines(input: {
    matchId: string;
    stepIds?: string[];
    afterLineNo?: number;
    limit: number;
  }): MysteryLineRecord[];
  putMysteryScriptInstall(input: Omit<MysteryScriptInstallRecord, 'broken' | 'removedAt'>): void;
  listMysteryScriptInstalls(): MysteryScriptInstallRecord[];
  setMysteryScriptInstallState(input: {
    scriptId: string;
    digest: string;
    broken?: boolean;
    removedAt?: number | null;
  }): boolean;
  /** 仍被任何对局（含已结束）引用的剧本版本，按 options.script.digest 统计。 */
  listReferencedMysteryScriptDigests(): string[];
}

export type GameStore = {
  [K in keyof SyncGameStore]: (
    ...args: Parameters<SyncGameStore[K]>
  ) => Promise<ReturnType<SyncGameStore[K]>>;
};
