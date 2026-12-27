import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { deckSchema } from '../../shared/games/ai-wars/decks.ts';
import type {
  MysteryLineRecord,
  MysteryScriptInstallRecord,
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

const mysteryLineSchema = z
  .object({
    lineNo: z.number().int().positive(),
    stepId: z.string().min(1).max(64),
    scope: z.string().regex(/^(public|group:\d{1,2})$/),
    seatId: id.nullable(),
    kind: z.enum(['say', 'report', 'nudge', 'narrate', 'recite', 'note']),
    addressee: id.nullable(),
    content: z.string().min(1).max(2000),
    status: z.enum(['shown', 'dropped']),
  })
  .strict();

const transferId = z.string().regex(/^[a-zA-Z0-9:._-]{1,128}$/);
const worldTransferSchema = z.strictObject({
  id: transferId,
  day: z.number().int().positive(),
  from: transferId,
  to: transferId,
  amount: z.number().int().positive(),
  kind: z.string().min(1).max(64),
  reference: transferId.optional(),
});

const listLinesSchema = z
  .object({
    matchId: id,
    stepIds: z.array(z.string().min(1).max(64)).max(64).optional(),
    afterLineNo: z.number().int().nonnegative().optional(),
    limit: z.number().int().min(1).max(500),
  })
  .strict();

const digestSchema = z.string().regex(/^[0-9a-f]{64}$/);
const installSchema = z
  .object({
    scriptId: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,127}$/),
    digest: digestSchema,
    version: z.string().min(1).max(32),
    format: z.number().int().positive(),
    source: z.enum(['builtin', 'market', 'import']),
    title: z.string().min(1).max(80),
    installedAt: now,
  })
  .strict();
const installStateSchema = z
  .object({
    scriptId: installSchema.shape.scriptId,
    digest: digestSchema,
    broken: z.boolean().optional(),
    removedAt: now.nullable().optional(),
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
    mysteryLines: z.array(mysteryLineSchema).max(50).optional(),
    worldTransfers: z.array(worldTransferSchema).max(5000).optional(),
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
    expected: z
      .strictObject({
        sequence: z.number().int().nonnegative(),
        calls: z.number().int().nonnegative(),
      })
      .optional(),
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

function writeWorldTransfers(
  db: DatabaseSync,
  matchId: string,
  sequence: number,
  transfers: z.output<typeof worldTransferSchema>[],
) {
  const insert = db.prepare(
    `INSERT INTO world_transfers
       (match_id, transfer_id, action_sequence, day, from_account, to_account, amount, kind, reference)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const t of transfers)
    insert.run(matchId, t.id, sequence, t.day, t.from, t.to, t.amount, t.kind, t.reference ?? null);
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
    ...(row.game === 'limea-world' && row.rule_version === 4
      ? {
          modelCallGroups: db
            .prepare(
              'SELECT purpose, round, count(*) AS calls FROM game_model_calls WHERE match_id = ? GROUP BY purpose, round',
            )
            .all(row.match_id) as unknown as NonNullable<GameMatchRecord['modelCallGroups']>,
        }
      : {}),
  });

  return {
    listAiWarsDecks() {
      return db
        .prepare(
          `SELECT deck_id AS id, hero, name, cards, revision, updated_at AS updatedAt
        FROM ai_wars_decks ORDER BY updated_at DESC, deck_id`,
        )
        .all()
        .map((row) => deckSchema.parse({ ...row, cards: JSON.parse(String(row.cards)) }));
    },
    saveAiWarsDeck(raw) {
      const { id, hero, name, cards, revision, updatedAt } = deckSchema.parse(raw);
      const json = JSON.stringify(cards);
      if (revision === 1) {
        return (
          db
            .prepare(
              `INSERT INTO ai_wars_decks(deck_id, hero, name, cards, revision, created_at, updated_at)
          VALUES (?, ?, ?, ?, 1, ?, ?) ON CONFLICT(deck_id) DO NOTHING`,
            )
            .run(id, hero, name, json, updatedAt, updatedAt).changes === 1
        );
      }
      // A stale edit must never overwrite a newer version or resurrect a deleted deck.
      return (
        db
          .prepare(
            `UPDATE ai_wars_decks SET name = ?, cards = ?, revision = revision + 1, updated_at = ?
        WHERE deck_id = ? AND hero = ? AND revision = ?`,
          )
          .run(name, json, updatedAt, id, hero, revision - 1).changes === 1
      );
    },
    deleteAiWarsDeck(id, revision) {
      return (
        db.prepare('DELETE FROM ai_wars_decks WHERE deck_id = ? AND revision = ?').run(id, revision)
          .changes === 1
      );
    },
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
          .prepare('SELECT sequence, game, rule_version FROM game_matches WHERE match_id = ?')
          .get(input.matchId) as Pick<MatchRow, 'sequence' | 'game' | 'rule_version'> | undefined;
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
        if (
          input.worldTransfers?.length &&
          (row.game !== 'limea-world' || ![2, 3, 4].includes(row.rule_version))
        )
          throw new Error('只有澄湾市场规则第 2 版至第 4 版对局可以写入市场流水');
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
        const insertLine = input.mysteryLines?.length
          ? db.prepare(
              `INSERT INTO mystery_lines(match_id, line_no, action_sequence, step_id, scope, seat_id, kind, addressee, content, status, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            )
          : null;
        for (const line of input.mysteryLines ?? [])
          insertLine!.run(
            input.matchId,
            line.lineNo,
            sequence,
            line.stepId,
            line.scope,
            line.seatId,
            line.kind,
            line.addressee,
            line.content,
            line.status,
            input.now,
          );
        if (input.worldTransfers?.length)
          writeWorldTransfers(db, input.matchId, sequence, input.worldTransfers);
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
      const { expected } = input;
      // 比较和预扣在同一条语句内完成，过期的回合、重连的旧队列均不能再取得额度。
      const guard = expected
        ? `FROM game_matches WHERE match_id=? AND status='active' AND sequence=?
        AND (SELECT count(*) FROM game_model_calls WHERE match_id=?)=?`
        : '';
      const result = db
        .prepare(
          `INSERT INTO game_model_calls(call_id, match_id, round, seat_id, purpose, status, usage, error_code, created_at, updated_at)
         SELECT ?, ?, ?, ?, ?, 'sent', NULL, NULL, ?, ? ${guard}`,
        )
        .run(
          input.callId,
          input.matchId,
          input.round,
          input.seatId,
          input.purpose,
          input.now,
          input.now,
          ...(expected ? [input.matchId, expected.sequence, input.matchId, expected.calls] : []),
        );
      if (!result.changes) throw new Error('game-conflict');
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
    listMysteryLines(raw) {
      const input = listLinesSchema.parse(raw);
      const steps = input.stepIds ?? [];
      const rows = db
        .prepare(
          `SELECT * FROM mystery_lines WHERE match_id = ? AND line_no > ?
           ${steps.length ? `AND step_id IN (${steps.map(() => '?').join(',')})` : ''}
           ORDER BY line_no LIMIT ?`,
        )
        .all(input.matchId, input.afterLineNo ?? 0, ...steps, input.limit) as unknown as {
        line_no: number;
        action_sequence: number;
        step_id: string;
        scope: string;
        seat_id: string | null;
        kind: MysteryLineRecord['kind'];
        addressee: string | null;
        content: string;
        status: MysteryLineRecord['status'];
        created_at: number;
      }[];
      return rows.map((row) => ({
        lineNo: row.line_no,
        actionSequence: row.action_sequence,
        stepId: row.step_id,
        scope: row.scope,
        seatId: row.seat_id,
        kind: row.kind,
        addressee: row.addressee,
        content: row.content,
        status: row.status,
        createdAt: row.created_at,
      }));
    },
    putMysteryScriptInstall(raw) {
      const input = installSchema.parse(raw);
      db.prepare(
        `INSERT INTO mystery_script_installs(script_id, digest, version, format, source, title, installed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(script_id, digest) DO UPDATE SET removed_at = NULL, broken = 0, source = excluded.source, installed_at = excluded.installed_at`,
      ).run(
        input.scriptId,
        input.digest,
        input.version,
        input.format,
        input.source,
        input.title,
        input.installedAt,
      );
    },
    listMysteryScriptInstalls() {
      const rows = db
        .prepare('SELECT * FROM mystery_script_installs ORDER BY script_id, installed_at DESC')
        .all() as unknown as {
        script_id: string;
        digest: string;
        version: string;
        format: number;
        source: MysteryScriptInstallRecord['source'];
        title: string;
        broken: number;
        removed_at: number | null;
        installed_at: number;
      }[];
      return rows.map((row) => ({
        scriptId: row.script_id,
        digest: row.digest,
        version: row.version,
        format: row.format,
        source: row.source,
        title: row.title,
        broken: row.broken === 1,
        removedAt: row.removed_at,
        installedAt: row.installed_at,
      }));
    },
    setMysteryScriptInstallState(raw) {
      const input = installStateSchema.parse(raw);
      const sets: string[] = [];
      const values: (number | null)[] = [];
      if (input.broken !== undefined) {
        sets.push('broken = ?');
        values.push(input.broken ? 1 : 0);
      }
      if (input.removedAt !== undefined) {
        sets.push('removed_at = ?');
        values.push(input.removedAt);
      }
      if (!sets.length) return false;
      return (
        Number(
          db
            .prepare(
              `UPDATE mystery_script_installs SET ${sets.join(', ')} WHERE script_id = ? AND digest = ?`,
            )
            .run(...values, input.scriptId, input.digest).changes,
        ) > 0
      );
    },
    listReferencedMysteryScriptDigests() {
      return (
        db
          .prepare(
            `SELECT DISTINCT json_extract(options, '$.script.digest') AS digest FROM game_matches
             WHERE game = 'mystery-script' AND json_extract(options, '$.script.digest') IS NOT NULL`,
          )
          .all() as { digest: string }[]
      ).map((row) => row.digest);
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
