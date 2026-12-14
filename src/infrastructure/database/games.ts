import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type {
  DrawGuessWordBankRecord,
  DrawGuessWordBankWord,
  GameMatchRecord,
  GameSeatRecord,
  SyncGameStore,
  UndercoverWordBankPair,
  UndercoverWordBankRecord,
} from '../../application/ports/game-store.ts';

export type GamesTransact = <T>(operation: () => T) => T;

const id = z.string().min(1).max(128);
const now = z.number().int().nonnegative();
const status = z.enum(['active', 'paused', 'finished', 'abandoned', 'incompatible']);
const json = z.unknown();
const MAX_JSON = 2_000_000;

const seatSchema = z
  .object({
    seatId: id,
    position: z.number().int().min(0).max(16),
    kind: z.enum(['user', 'character']),
    characterId: id.optional(),
    characterRevision: z.number().int().positive().optional(),
    displayName: z.string().min(1).max(80),
  })
  .strict();

const createSchema = z
  .object({
    matchId: id,
    game: z.string().min(1).max(64),
    ruleVersion: z.number().int().positive(),
    options: json,
    state: json,
    seats: z.array(seatSchema).min(1).max(16),
    now,
  })
  .strict();

const commitSchema = z
  .object({
    matchId: id,
    expectedSequence: z.number().int().nonnegative(),
    seatId: id.nullable(),
    actor: z.enum(['user', 'character', 'system']),
    action: json,
    events: json,
    clientActionId: id.nullable(),
    state: json,
    status,
    result: json.optional(),
    now,
  })
  .strict();

const assetSchema = z
  .object({
    matchId: id,
    round: z.number().int().nonnegative(),
    kind: z.string().min(1).max(32),
    segment: z.number().int().nonnegative(),
    data: json,
    now,
  })
  .strict();

const beginCallSchema = z
  .object({
    callId: id,
    matchId: id,
    round: z.number().int().nonnegative(),
    seatId: id,
    purpose: z.string().min(1).max(32),
    now,
  })
  .strict();

const settleCallSchema = z
  .object({
    callId: id,
    status: z.enum(['settled', 'failed']),
    usage: json.optional(),
    errorCode: z.string().max(120).optional(),
    now,
  })
  .strict();

const chatSchema = z
  .object({
    messageId: id,
    matchId: id,
    round: z.number().int().nonnegative(),
    seatId: id,
    content: z.string().max(400),
    status: z.enum(['shown', 'hidden-answer', 'dropped-pace', 'dropped-blocked']),
    now,
  })
  .strict();

const wordBankWordSchema = z
  .object({
    answer: z.string().min(2).max(16),
    category: z.string().min(1).max(20),
    difficulty: z.union([z.literal(1), z.literal(2), z.literal(3)]),
    aliases: z.array(z.string().min(2).max(16)).max(8),
  })
  .strict();

const createWordBankSchema = z
  .object({
    bankId: id,
    name: z.string().min(1).max(80),
    prompt: z.string().min(1).max(500),
    words: z.array(wordBankWordSchema).min(12).max(100),
    now,
  })
  .strict();

interface WordBankRow {
  bank_id: string;
  name: string;
  prompt: string;
  words: string;
  word_count: number;
  created_at: number;
  updated_at: number;
}

const undercoverPairSchema = z
  .object({
    id: id,
    words: z.tuple([z.string().min(2).max(16), z.string().min(2).max(16)]),
    category: z.string().min(1).max(20),
    difficulty: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  })
  .strict();

const createUndercoverWordBankSchema = z
  .object({
    bankId: id,
    name: z.string().min(1).max(80),
    prompt: z.string().min(1).max(500),
    pairs: z.array(undercoverPairSchema).min(8).max(100),
    now,
  })
  .strict();

interface UndercoverWordBankRow {
  bank_id: string;
  name: string;
  prompt: string;
  pairs: string;
  pair_count: number;
  created_at: number;
  updated_at: number;
}

function encode(value: unknown): string {
  const text = JSON.stringify(value ?? null);
  if (text.length > MAX_JSON) throw new Error('游戏数据过大');
  return text;
}

function decode(value: unknown): unknown {
  return value === null || value === undefined ? null : (JSON.parse(String(value)) as unknown);
}

interface MatchRow {
  match_id: string;
  game: string;
  rule_version: number;
  status: GameMatchRecord['status'];
  options: string;
  sequence: number;
  state: string;
  result: string | null;
  created_at: number;
  updated_at: number;
}

interface SeatRow {
  seat_id: string;
  position: number;
  kind: 'user' | 'character';
  character_id: string | null;
  character_revision: number | null;
  display_name: string;
}

export function createGamesRepositories(db: DatabaseSync, transact: GamesTransact): SyncGameStore {
  const seatsOf = (matchId: string): GameSeatRecord[] =>
    (
      db
        .prepare(
          'SELECT seat_id, position, kind, character_id, character_revision, display_name FROM game_seats WHERE match_id = ? ORDER BY position',
        )
        .all(matchId) as unknown as SeatRow[]
    ).map((row) => ({
      seatId: row.seat_id,
      position: row.position,
      kind: row.kind,
      ...(row.character_id ? { characterId: row.character_id } : {}),
      ...(row.character_revision ? { characterRevision: row.character_revision } : {}),
      displayName: row.display_name,
    }));
  const callsOf = (matchId: string): number =>
    Number(
      (
        db
          .prepare('SELECT count(*) AS n FROM game_model_calls WHERE match_id = ?')
          .get(matchId) as { n: number }
      ).n,
    );
  const toRecord = (row: MatchRow): GameMatchRecord => ({
    matchId: row.match_id,
    game: row.game,
    ruleVersion: row.rule_version,
    status: row.status,
    options: decode(row.options),
    sequence: row.sequence,
    state: decode(row.state),
    result: decode(row.result),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    seats: seatsOf(row.match_id),
    modelCalls: callsOf(row.match_id),
  });

  return {
    createGameMatch(raw) {
      const input = createSchema.parse(raw);
      transact(() => {
        db.prepare(
          `INSERT INTO game_matches(match_id, game, rule_version, status, options, sequence, state, result, created_at, updated_at)
           VALUES (?, ?, ?, 'active', ?, 0, ?, NULL, ?, ?)`,
        ).run(
          input.matchId,
          input.game,
          input.ruleVersion,
          encode(input.options),
          encode(input.state),
          input.now,
          input.now,
        );
        const insert = db.prepare(
          'INSERT INTO game_seats(match_id, seat_id, position, kind, character_id, character_revision, display_name) VALUES (?, ?, ?, ?, ?, ?, ?)',
        );
        for (const seat of input.seats)
          insert.run(
            input.matchId,
            seat.seatId,
            seat.position,
            seat.kind,
            seat.characterId ?? null,
            seat.characterRevision ?? null,
            seat.displayName,
          );
      });
    },
    getGameMatch(matchId) {
      const row = db
        .prepare('SELECT * FROM game_matches WHERE match_id = ?')
        .get(id.parse(matchId)) as unknown as MatchRow | undefined;
      return row ? toRecord(row) : null;
    },
    listGameMatches(raw) {
      const input = z
        .object({ game: z.string().min(1).max(64), limit: z.number().int().min(1).max(100) })
        .parse(raw);
      return (
        db
          .prepare('SELECT * FROM game_matches WHERE game = ? ORDER BY updated_at DESC LIMIT ?')
          .all(input.game, input.limit) as unknown as MatchRow[]
      ).map(toRecord);
    },
    commitGameAction(raw) {
      const input = commitSchema.parse(raw);
      return transact(() => {
        const row = db
          .prepare('SELECT sequence FROM game_matches WHERE match_id = ?')
          .get(input.matchId) as { sequence: number } | undefined;
        if (!row) return { ok: false as const, reason: 'missing' as const, sequence: 0 };
        if (input.clientActionId) {
          const previous = db
            .prepare(
              'SELECT sequence, events FROM game_actions WHERE match_id = ? AND client_action_id = ?',
            )
            .get(input.matchId, input.clientActionId) as
            { sequence: number; events: string } | undefined;
          if (previous)
            return {
              ok: false as const,
              reason: 'duplicate' as const,
              sequence: previous.sequence,
              events: decode(previous.events),
            };
        }
        if (row.sequence !== input.expectedSequence)
          return { ok: false as const, reason: 'conflict' as const, sequence: row.sequence };
        const sequence = row.sequence + 1;
        db.prepare(
          `INSERT INTO game_actions(match_id, sequence, seat_id, actor, action, events, client_action_id, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          input.matchId,
          sequence,
          input.seatId,
          input.actor,
          encode(input.action),
          encode(input.events),
          input.clientActionId,
          input.now,
        );
        db.prepare(
          `UPDATE game_matches SET sequence = ?, state = ?, status = ?, result = COALESCE(?, result), updated_at = ?
           WHERE match_id = ?`,
        ).run(
          sequence,
          encode(input.state),
          input.status,
          input.result === undefined ? null : encode(input.result),
          input.now,
          input.matchId,
        );
        return { ok: true as const, sequence };
      });
    },
    findGameAction(raw) {
      const input = z.object({ matchId: id, clientActionId: id }).strict().parse(raw);
      const row = db
        .prepare('SELECT sequence FROM game_actions WHERE match_id = ? AND client_action_id = ?')
        .get(input.matchId, input.clientActionId) as { sequence: number } | undefined;
      return row?.sequence ?? null;
    },
    deleteGameMatch(matchId) {
      db.prepare('DELETE FROM game_matches WHERE match_id = ?').run(id.parse(matchId));
    },
    putGameAsset(raw) {
      const input = assetSchema.parse(raw);
      db.prepare(
        `INSERT INTO game_assets(match_id, round, kind, segment, data, updated_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(match_id, round, kind, segment) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`,
      ).run(input.matchId, input.round, input.kind, input.segment, encode(input.data), input.now);
    },
    listGameAssets(matchId) {
      return (
        db
          .prepare(
            'SELECT round, kind, segment, data FROM game_assets WHERE match_id = ? ORDER BY round, kind, segment',
          )
          .all(id.parse(matchId)) as unknown as {
          round: number;
          kind: string;
          segment: number;
          data: string;
        }[]
      ).map((row) => ({
        round: row.round,
        kind: row.kind,
        segment: row.segment,
        data: decode(row.data),
      }));
    },
    beginGameModelCall(raw) {
      const input = beginCallSchema.parse(raw);
      db.prepare(
        `INSERT INTO game_model_calls(call_id, match_id, round, seat_id, purpose, status, usage, error_code, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'sent', NULL, NULL, ?, ?)`,
      ).run(
        input.callId,
        input.matchId,
        input.round,
        input.seatId,
        input.purpose,
        input.now,
        input.now,
      );
    },
    settleGameModelCall(raw) {
      const input = settleCallSchema.parse(raw);
      db.prepare(
        `UPDATE game_model_calls SET status = ?, usage = ?, error_code = ?, updated_at = ?
         WHERE call_id = ? AND status IN ('pending','sent')`,
      ).run(
        input.status,
        input.usage === undefined ? null : encode(input.usage),
        input.errorCode ?? null,
        input.now,
        input.callId,
      );
    },
    addGameChat(raw) {
      const input = chatSchema.parse(raw);
      db.prepare(
        'INSERT INTO game_chat(message_id, match_id, round, seat_id, content, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      ).run(
        input.messageId,
        input.matchId,
        input.round,
        input.seatId,
        input.content,
        input.status,
        input.now,
      );
    },
    recoverGameMatches() {
      return transact(() => {
        const unknownCalls = Number(
          db
            .prepare(
              "UPDATE game_model_calls SET status = 'unknown' WHERE status IN ('pending','sent')",
            )
            .run().changes,
        );
        const matchIds = (
          db.prepare("SELECT match_id FROM game_matches WHERE status = 'active'").all() as {
            match_id: string;
          }[]
        ).map((row) => row.match_id);
        return { matchIds, unknownCalls };
      });
    },
    createDrawGuessWordBank(raw) {
      const input = createWordBankSchema.parse(raw);
      db.prepare(
        `INSERT INTO draw_guess_word_banks(bank_id, name, prompt, words, word_count, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        input.bankId,
        input.name,
        input.prompt,
        encode(input.words),
        input.words.length,
        input.now,
        input.now,
      );
    },
    getDrawGuessWordBank(bankId) {
      const row = db
        .prepare('SELECT * FROM draw_guess_word_banks WHERE bank_id = ?')
        .get(id.parse(bankId)) as unknown as WordBankRow | undefined;
      return row ? toWordBankRecord(row) : null;
    },
    listDrawGuessWordBanks() {
      return (
        db
          .prepare('SELECT * FROM draw_guess_word_banks ORDER BY created_at DESC LIMIT 100')
          .all() as unknown as WordBankRow[]
      ).map(toWordBankRecord);
    },
    deleteDrawGuessWordBank(bankId) {
      return (
        Number(
          db.prepare('DELETE FROM draw_guess_word_banks WHERE bank_id = ?').run(id.parse(bankId))
            .changes,
        ) > 0
      );
    },
    createUndercoverWordBank(raw) {
      const input = createUndercoverWordBankSchema.parse(raw);
      db.prepare(
        `INSERT INTO undercover_word_banks(bank_id, name, prompt, pairs, pair_count, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        input.bankId,
        input.name,
        input.prompt,
        encode(input.pairs),
        input.pairs.length,
        input.now,
        input.now,
      );
    },
    getUndercoverWordBank(bankId) {
      const row = db
        .prepare('SELECT * FROM undercover_word_banks WHERE bank_id = ?')
        .get(id.parse(bankId)) as unknown as UndercoverWordBankRow | undefined;
      return row ? toUndercoverWordBankRecord(row) : null;
    },
    listUndercoverWordBanks() {
      return (
        db
          .prepare('SELECT * FROM undercover_word_banks ORDER BY created_at DESC LIMIT 100')
          .all() as unknown as UndercoverWordBankRow[]
      ).map(toUndercoverWordBankRecord);
    },
    deleteUndercoverWordBank(bankId) {
      return (
        Number(
          db.prepare('DELETE FROM undercover_word_banks WHERE bank_id = ?').run(id.parse(bankId))
            .changes,
        ) > 0
      );
    },
  };
}

function toWordBankRecord(row: WordBankRow): DrawGuessWordBankRecord {
  return {
    bankId: row.bank_id,
    name: row.name,
    prompt: row.prompt,
    words: decode(row.words) as DrawGuessWordBankWord[],
    wordCount: row.word_count,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toUndercoverWordBankRecord(row: UndercoverWordBankRow): UndercoverWordBankRecord {
  return {
    bankId: row.bank_id,
    name: row.name,
    prompt: row.prompt,
    pairs: decode(row.pairs) as UndercoverWordBankPair[],
    pairCount: row.pair_count,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
