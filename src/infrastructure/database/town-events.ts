import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type {
  ClaimTownEventPolishResult,
  SyncTownEventsStore,
  TownEventParticipantProfile,
  TownEventPolishJobState,
} from '../../application/ports/town-events-store.ts';
import {
  BLANK_CHARACTER_ID,
  type CharacterRuntime,
} from '../../shared/contracts/character-library.ts';
import {
  updateTownEventSettingsSchema,
  type TownEventSettingsState,
} from '../../shared/contracts/town-events.ts';

export type TownEventsTransact = <T>(operation: () => T) => T;

interface ParticipantStamp {
  characterId: string;
  cardRevision: number;
  residentGeneration?: number;
}

function readParticipantStamps(stored: unknown): ParticipantStamp[] {
  const stamps = JSON.parse(String(stored)) as ParticipantStamp[];
  return Array.isArray(stamps) ? stamps : [];
}

function participantsUnchanged(db: DatabaseSync, stored: unknown): boolean {
  const stamps = readParticipantStamps(stored);
  const latestRevision = db.prepare(
    'SELECT latest_revision FROM character_library WHERE character_id = ?',
  );
  return (
    stamps.length > 0 &&
    stamps.every((stamp) => {
      if (!stamp?.characterId || stamp.characterId === BLANK_CHARACTER_ID) return false;
      const current = latestRevision.get(stamp.characterId);
      return current !== undefined && Number(current.latest_revision) === stamp.cardRevision;
    })
  );
}

function readSettings(db: DatabaseSync): TownEventSettingsState {
  const row = db
    .prepare('SELECT enabled, daily_polish_limit, revision FROM town_event_settings WHERE id = 1')
    .get()!;
  return {
    enabled: Boolean(row.enabled),
    dailyPolishLimit: Number(row.daily_polish_limit),
    revision: Number(row.revision),
  };
}

function loadParticipantProfile(
  db: DatabaseSync,
  characterId: string,
): TownEventParticipantProfile | null {
  if (!characterId || characterId === BLANK_CHARACTER_ID) return null;
  // 仅读取公开角色卡面字段（名字、简介、性格、语气摘要），绝不读取私聊、记忆或团队通信。
  const row = db
    .prepare(
      `SELECT r.runtime, r.revision, json_extract(r.summary, '$.name') AS name,
       json_extract(r.summary, '$.description') AS description
       FROM character_library c
       JOIN character_revisions r ON r.character_id = c.character_id AND r.revision = c.latest_revision
       WHERE c.character_id = ?`,
    )
    .get(characterId);
  if (!row) return null;
  let runtime: Partial<CharacterRuntime>;
  try {
    runtime = JSON.parse(String(row.runtime)) as Partial<CharacterRuntime>;
  } catch {
    runtime = {};
  }
  return {
    characterId,
    name: String(row.name ?? ''),
    description: String(row.description ?? ''),
    cardRevision: Number(row.revision),
    system: typeof runtime.system === 'string' ? runtime.system : '',
    soul: typeof runtime.soul === 'string' ? runtime.soul : '',
    voiceExamples: typeof runtime.voiceExamples === 'string' ? runtime.voiceExamples : '',
  };
}

export function createTownEventsRepositories(
  db: DatabaseSync,
  transact: TownEventsTransact,
): SyncTownEventsStore {
  return {
    getTownEventSettings() {
      return readSettings(db);
    },

    updateTownEventSettings(input) {
      const parsed = updateTownEventSettingsSchema.parse(input);
      return transact(() => {
        const current = readSettings(db);
        const nextEnabled = parsed.enabled ?? current.enabled;
        const nextLimit = parsed.dailyPolishLimit ?? current.dailyPolishLimit;
        if (nextEnabled !== current.enabled || nextLimit !== current.dailyPolishLimit) {
          db.prepare(
            'UPDATE town_event_settings SET enabled = ?, daily_polish_limit = ?, revision = revision + 1 WHERE id = 1',
          ).run(nextEnabled ? 1 : 0, nextLimit);
          if (!nextEnabled || nextLimit === 0) {
            db.prepare(
              `UPDATE town_event_polish_jobs SET state = 'skip'
               WHERE state = 'claimed' AND (dispatch_day IS NULL OR ?)`,
            ).run(nextEnabled ? 0 : 1);
          }
        }
        return readSettings(db);
      });
    },

    claimTownEventPolish({
      eventKey,
      pluginDigest,
      participants: requested,
      localDay,
      now,
    }): ClaimTownEventPolishResult {
      return transact(() => {
        const settings = readSettings(db);
        if (!settings.enabled) return { status: 'disabled' };
        const generations = new Map<string, number>();
        for (const { characterId, residentGeneration } of requested) {
          const seen = generations.get(characterId);
          if (seen !== undefined && seen !== residentGeneration) {
            return { status: 'invalid-resident' };
          }
          generations.set(characterId, residentGeneration);
        }
        if (generations.size === 0) return { status: 'invalid-resident' };

        const existing = db
          .prepare(
            `SELECT state, polished_text, plugin_digest, participant_stamps
             FROM town_event_polish_jobs WHERE event_key = ?`,
          )
          .get(eventKey);
        if (existing) {
          const state = String(existing.state) as TownEventPolishJobState;
          if (state !== 'polished') return { status: 'existing', state, polishedText: null };
          const stamps = readParticipantStamps(existing.participant_stamps);
          if (
            existing.plugin_digest !== pluginDigest ||
            stamps.length !== generations.size ||
            !stamps.every(
              (stamp) =>
                stamp?.residentGeneration !== undefined &&
                generations.get(stamp.characterId) === stamp.residentGeneration,
            )
          ) {
            return { status: 'existing', state: 'skip', polishedText: null };
          }
          return {
            status: 'existing',
            state,
            polishedText: existing.polished_text === null ? null : String(existing.polished_text),
          };
        }
        const usedRow = db
          .prepare(
            `SELECT COUNT(*) AS count FROM town_event_polish_jobs
             WHERE dispatch_day = ? OR (state = 'claimed' AND dispatch_day IS NULL AND local_day = ?)`,
          )
          .get(localDay, localDay);
        const usedCount = Number(usedRow?.count ?? 0);
        if (usedCount >= settings.dailyPolishLimit) {
          return { status: 'quota-exceeded' };
        }
        const participants: TownEventParticipantProfile[] = [];
        const stamps: ParticipantStamp[] = [];
        for (const [characterId, residentGeneration] of generations) {
          const profile = loadParticipantProfile(db, characterId);
          if (!profile) {
            return { status: 'invalid-resident' };
          }
          participants.push(profile);
          stamps.push({ characterId, cardRevision: profile.cardRevision, residentGeneration });
        }
        const jobId = randomUUID();
        db.prepare(
          `INSERT INTO town_event_polish_jobs
           (id, event_key, plugin_digest, participant_stamps, local_day, state, polished_text, created_at)
           VALUES (?, ?, ?, ?, ?, 'claimed', NULL, ?)`,
        ).run(jobId, eventKey, pluginDigest, JSON.stringify(stamps), localDay, now);
        return {
          status: 'claimed',
          jobId,
          revision: settings.revision,
          participants,
        };
      });
    },

    startTownEventPolishJob({ jobId, localDay }) {
      return transact(() => {
        const settings = readSettings(db);
        if (!settings.enabled) return 'disabled';
        const usedRow = db
          .prepare('SELECT COUNT(*) AS count FROM town_event_polish_jobs WHERE dispatch_day = ?')
          .get(localDay);
        if (Number(usedRow?.count ?? 0) >= settings.dailyPolishLimit) return 'quota-exceeded';
        const row = db
          .prepare(
            `SELECT participant_stamps FROM town_event_polish_jobs
             WHERE id = ? AND state = 'claimed' AND dispatch_day IS NULL`,
          )
          .get(jobId);
        if (!row) return 'disabled';
        if (!participantsUnchanged(db, row.participant_stamps)) return 'invalid-resident';
        db.prepare('UPDATE town_event_polish_jobs SET dispatch_day = ? WHERE id = ?').run(
          localDay,
          jobId,
        );
        return 'started';
      });
    },

    settleTownEventPolishJob({ jobId, state, polishedText = null }) {
      return transact(() => {
        const settle = db.prepare(
          `UPDATE town_event_polish_jobs SET state = ?, polished_text = ?
           WHERE id = ? AND state = 'claimed'`,
        );
        if (state === 'polished') {
          const row = db
            .prepare(
              `SELECT participant_stamps FROM town_event_polish_jobs
               WHERE id = ? AND state = 'claimed' AND dispatch_day IS NOT NULL`,
            )
            .get(jobId);
          if (
            !row ||
            !readSettings(db).enabled ||
            !participantsUnchanged(db, row.participant_stamps)
          ) {
            settle.run('skip', null, jobId);
            return false;
          }
        }
        return (
          Number(settle.run(state, state === 'polished' ? polishedText : null, jobId).changes) === 1
        );
      });
    },

    skipClaimedTownEventPolishJobs(input) {
      return transact(() => {
        const characterId = input?.characterId;
        if (!characterId) {
          return Number(
            db
              .prepare("UPDATE town_event_polish_jobs SET state = 'skip' WHERE state = 'claimed'")
              .run().changes,
          );
        }
        const rows = db
          .prepare(
            "SELECT id, participant_stamps FROM town_event_polish_jobs WHERE state = 'claimed'",
          )
          .all();
        let skipped = 0;
        const update = db.prepare(
          "UPDATE town_event_polish_jobs SET state = 'skip' WHERE id = ? AND state = 'claimed'",
        );
        for (const row of rows) {
          if (
            readParticipantStamps(row.participant_stamps).some(
              (stamp) => stamp?.characterId === characterId,
            )
          ) {
            skipped += Number(update.run(String(row.id)).changes);
          }
        }
        return skipped;
      });
    },

    recoverTownEventPolishJobs() {
      return transact(() => {
        return Number(
          db
            .prepare(
              `UPDATE town_event_polish_jobs
               SET state = CASE WHEN dispatch_day IS NULL THEN 'skip' ELSE 'unknown' END
               WHERE state = 'claimed'`,
            )
            .run().changes,
        );
      });
    },
  };
}
