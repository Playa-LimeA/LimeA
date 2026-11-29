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
          if (!nextEnabled) {
            db.prepare(
              "UPDATE town_event_polish_jobs SET state = 'skip' WHERE state = 'claimed'",
            ).run();
          }
        }
        return readSettings(db);
      });
    },

    claimTownEventPolish({
      eventKey,
      pluginDigest,
      participantIds,
      localDay,
      now,
    }): ClaimTownEventPolishResult {
      return transact(() => {
        const existing = db
          .prepare('SELECT state, polished_text FROM town_event_polish_jobs WHERE event_key = ?')
          .get(eventKey);
        if (existing) {
          return {
            status: 'existing',
            state: String(existing.state) as TownEventPolishJobState,
            polishedText: existing.polished_text === null ? null : String(existing.polished_text),
          };
        }
        const settings = readSettings(db);
        if (!settings.enabled) {
          return { status: 'disabled' };
        }
        const usedRow = db
          .prepare(
            "SELECT COUNT(*) AS count FROM town_event_polish_jobs WHERE local_day = ? AND state IN ('claimed', 'polished', 'failed', 'unknown')",
          )
          .get(localDay);
        const usedCount = Number(usedRow?.count ?? 0);
        if (usedCount >= settings.dailyPolishLimit) {
          return { status: 'quota-exceeded' };
        }
        const uniqueIds = [...new Set(participantIds)];
        if (uniqueIds.length === 0) {
          return { status: 'invalid-resident' };
        }
        const participants: TownEventParticipantProfile[] = [];
        for (const characterId of uniqueIds) {
          const profile = loadParticipantProfile(db, characterId);
          if (!profile) {
            return { status: 'invalid-resident' };
          }
          participants.push(profile);
        }
        const stamps: ParticipantStamp[] = participants.map((participant) => ({
          characterId: participant.characterId,
          cardRevision: participant.cardRevision,
        }));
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

    validateTownEventPolishJob({ jobId }) {
      const settings = readSettings(db);
      if (!settings.enabled) return false;
      const row = db
        .prepare(
          "SELECT participant_stamps FROM town_event_polish_jobs WHERE id = ? AND state = 'claimed'",
        )
        .get(jobId);
      if (!row) return false;
      let stamps: ParticipantStamp[];
      try {
        stamps = JSON.parse(String(row.participant_stamps)) as ParticipantStamp[];
      } catch {
        return false;
      }
      if (!Array.isArray(stamps) || stamps.length === 0) return false;
      for (const stamp of stamps) {
        if (!stamp.characterId || stamp.characterId === BLANK_CHARACTER_ID) return false;
        const current = db
          .prepare('SELECT latest_revision FROM character_library WHERE character_id = ?')
          .get(stamp.characterId);
        if (!current || Number(current.latest_revision) !== stamp.cardRevision) return false;
      }
      return true;
    },

    settleTownEventPolishJob({ jobId, state, polishedText = null }) {
      transact(() => {
        db.prepare(
          "UPDATE town_event_polish_jobs SET state = ?, polished_text = ? WHERE id = ? AND state = 'claimed'",
        ).run(state, state === 'polished' ? polishedText : null, jobId);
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
          try {
            const stamps = JSON.parse(String(row.participant_stamps)) as ParticipantStamp[];
            if (stamps.some((stamp) => stamp.characterId === characterId)) {
              skipped += Number(update.run(String(row.id)).changes);
            }
          } catch {
            // ignore malformed row
          }
        }
        return skipped;
      });
    },

    recoverTownEventPolishJobs() {
      return transact(() => {
        return Number(
          db
            .prepare("UPDATE town_event_polish_jobs SET state = 'unknown' WHERE state = 'claimed'")
            .run().changes,
        );
      });
    },
  };
}
