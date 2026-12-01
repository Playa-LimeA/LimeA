import type { DatabaseSync } from 'node:sqlite';
import {
  speechStateSchema,
  DEFAULT_SPEECH_CONFIG,
  type SpeechTask,
} from '../../shared/contracts/speech.ts';
import type { SpeechStore } from '../../application/ports/speech-store.ts';
import { fail } from './errors.ts';
import { speechLibrarySchema } from '../../shared/contracts/speech-channels.ts';
import { MIMO_PROVIDER_ID, MIMO_REFERENCE_FIELD } from '../../shared/contracts/mimo-speech.ts';
import {
  replaceSpeechVoicesSchema,
  speechVoiceSchema,
} from '../../shared/contracts/speech-voices.ts';
type SyncSpeechStore = {
  [K in keyof SpeechStore]: (
    ...args: Parameters<SpeechStore[K]>
  ) => Awaited<ReturnType<SpeechStore[K]>>;
};
export function createSpeechRepositories(db: DatabaseSync): SyncSpeechStore {
  const getSpeechState: SyncSpeechStore['getSpeechState'] = () => {
    const row = db.prepare('SELECT payload FROM speech_settings WHERE singleton=1').get();
    return row
      ? speechStateSchema.parse(JSON.parse(String(row['payload'])))
      : { revision: 0, config: { ...DEFAULT_SPEECH_CONFIG }, credential: null };
  };
  return {
    saveSpeechFile(input) {
      db.prepare('INSERT INTO speech_file_references VALUES(?,?,?,?,?,?)').run(
        input.reference,
        input.providerId,
        input.path,
        input.bytes,
        input.modifiedAt,
        Date.now(),
      );
    },
    getSpeechFile(reference) {
      const row = db
        .prepare(
          'SELECT reference,provider_id AS providerId,path,bytes,modified_at AS modifiedAt FROM speech_file_references WHERE reference=?',
        )
        .get(reference);
      return row ? (row as unknown as Awaited<ReturnType<SpeechStore['getSpeechFile']>>) : null;
    },
    getSpeechReferenceAudio(reference, profileId) {
      const row = db
        .prepare(
          'SELECT format,audio FROM speech_reference_audio WHERE reference=? AND profile_id=?',
        )
        .get(reference, profileId);
      return (row as ReturnType<SyncSpeechStore['getSpeechReferenceAudio']> | undefined) ?? null;
    },
    pruneSpeechReferenceAudio() {
      db.prepare(
        `DELETE FROM speech_reference_audio
         WHERE NOT EXISTS (
           SELECT 1
           FROM speech_channel_settings s, json_each(s.payload, '$.profiles') p
           WHERE s.singleton=1 AND p.key=speech_reference_audio.profile_id
             AND json_extract(p.value, '$.providerId')=?
             AND json_extract(p.value, ?)=speech_reference_audio.reference
         )`,
      ).run(MIMO_PROVIDER_ID, `$.options.${MIMO_REFERENCE_FIELD}`);
    },
    getSpeechLibrary() {
      const row = db.prepare('SELECT payload FROM speech_channel_settings WHERE singleton=1').get();
      return row ? speechLibrarySchema.parse(JSON.parse(String(row['payload']))) : null;
    },
    saveSpeechLibrary({ expectedRevision, state: raw, referenceAudio }) {
      const state = speechLibrarySchema.parse(raw);
      if (state.revision !== expectedRevision + 1)
        fail('speech-config-invalid', '语音配置版本无效');
      db.exec('BEGIN IMMEDIATE');
      try {
        const row = db
          .prepare('SELECT payload FROM speech_channel_settings WHERE singleton=1')
          .get();
        const revision = row
          ? Number(JSON.parse(String(row['payload'])).revision)
          : getSpeechState().revision;
        if (revision !== expectedRevision) fail('speech-settings-conflict', '语音配置已变化');
        if (referenceAudio) {
          const profile = state.profiles[referenceAudio.profileId];
          if (
            profile?.providerId !== MIMO_PROVIDER_ID ||
            profile.options[MIMO_REFERENCE_FIELD] !== referenceAudio.reference
          )
            fail('speech-reference-invalid', '参考音频与音色档案不匹配');
          db.prepare(
            'INSERT INTO speech_reference_audio(reference,profile_id,format,audio) VALUES(?,?,?,?)',
          ).run(
            referenceAudio.reference,
            referenceAudio.profileId,
            referenceAudio.format,
            referenceAudio.audio,
          );
        }
        db.prepare(
          'INSERT INTO speech_channel_settings VALUES(1,?) ON CONFLICT(singleton) DO UPDATE SET payload=excluded.payload',
        ).run(JSON.stringify(state));
        // 保留旧公开入口；全局版本也供目录刷新事务核对。
        const minimax = state.configurations['limea.minimax'];
        const old = {
          revision: state.revision,
          config: {
            ...DEFAULT_SPEECH_CONFIG,
            ...minimax?.options,
            enabled: state.enabled,
            autoRead: state.autoRead,
            streaming: state.streaming,
          },
          credential: minimax?.credentials['apiKey'] ?? null,
        };
        db.prepare(
          'INSERT INTO speech_settings VALUES(1,?) ON CONFLICT(singleton) DO UPDATE SET payload=excluded.payload',
        ).run(JSON.stringify(speechStateSchema.parse(old)));
        db.exec('COMMIT');
        return state;
      } catch (error) {
        if (db.isTransaction) db.exec('ROLLBACK');
        throw error;
      }
    },
    getSpeechVoiceCatalog({ providerId, credentialScope }) {
      const row = db
        .prepare(
          'SELECT refreshed_at FROM speech_voice_catalogs WHERE provider_id=? AND credential_scope=?',
        )
        .get(providerId, credentialScope);
      const voices = db
        .prepare(
          'SELECT voice_id AS voiceId,name,kind,description,created_time AS createdTime FROM speech_voices WHERE provider_id=? AND credential_scope=? AND available=1 ORDER BY kind,name,voice_id',
        )
        .all(providerId, credentialScope)
        .map((voice) =>
          speechVoiceSchema.parse({
            ...voice,
            providerId,
            description: JSON.parse(String(voice['description'])),
          }),
        );
      return { providerId, refreshedAt: row ? Number(row['refreshed_at']) : null, voices };
    },
    replaceSpeechVoices(raw) {
      const input = replaceSpeechVoicesSchema.parse(raw);
      db.exec('BEGIN IMMEDIATE');
      try {
        if (getSpeechState().revision !== input.expectedRevision)
          fail('speech-settings-conflict', '查询期间语音设置已变化，请重新查询');
        db.prepare(
          'INSERT INTO speech_voice_catalogs VALUES(?,?,?) ON CONFLICT(provider_id,credential_scope) DO UPDATE SET refreshed_at=excluded.refreshed_at',
        ).run(input.providerId, input.credentialScope, input.refreshedAt);
        db.prepare(
          'UPDATE speech_voices SET available=0,updated_at=? WHERE provider_id=? AND credential_scope=?',
        ).run(input.refreshedAt, input.providerId, input.credentialScope);
        const upsert = db.prepare(
          'INSERT INTO speech_voices VALUES(?,?,?,?,?,?,?,1,?) ON CONFLICT(provider_id,credential_scope,voice_id) DO UPDATE SET name=excluded.name,kind=excluded.kind,description=excluded.description,created_time=excluded.created_time,available=1,updated_at=excluded.updated_at',
        );
        for (const voice of input.voices)
          upsert.run(
            input.providerId,
            input.credentialScope,
            voice.voiceId,
            voice.name,
            voice.kind,
            JSON.stringify(voice.description),
            voice.createdTime,
            input.refreshedAt,
          );
        db.exec('COMMIT');
      } catch (error) {
        if (db.isTransaction) db.exec('ROLLBACK');
        throw error;
      }
    },
    getSpeechState,
    saveSpeechState({ expectedRevision, state: raw }) {
      const state = speechStateSchema.parse(raw);
      if (state.revision !== expectedRevision + 1) fail('speech-settings-invalid', '语音配置无效');
      db.exec('BEGIN IMMEDIATE');
      try {
        if (getSpeechState().revision !== expectedRevision)
          fail('speech-settings-conflict', '语音设置已变化，请重新打开');
        db.prepare(
          'INSERT INTO speech_settings VALUES(1,?) ON CONFLICT(singleton) DO UPDATE SET payload=excluded.payload',
        ).run(JSON.stringify(state));
        db.exec('COMMIT');
        return state;
      } catch (e) {
        if (db.isTransaction) db.exec('ROLLBACK');
        throw e;
      }
    },
    prepareSpeechTask(task) {
      if (task.status !== 'running' || Buffer.byteLength(task.input) > 262144)
        fail('speech-task-invalid', '语音请求无效');
      const input = JSON.parse(task.input) as {
        automatic?: boolean;
        messageId?: string;
        partId?: string;
      };
      if (
        task.kind === 'synthesis' &&
        input.automatic &&
        input.messageId &&
        db
          .prepare(
            "SELECT 1 FROM speech_tasks WHERE kind='synthesis' AND json_extract(input,'$.automatic')=1 AND json_extract(input,'$.messageId')=? AND COALESCE(json_extract(input,'$.partId'),'')=?",
          )
          .get(input.messageId, input.partId ?? '')
      )
        fail('speech-request-exists', '该答复或段落已有自动朗读记录');
      db.prepare('INSERT INTO speech_tasks VALUES(?,?,?,?,?,?,?)').run(
        task.requestId,
        task.kind,
        task.status,
        task.input,
        task.result,
        task.createdAt,
        task.updatedAt,
      );
    },
    finishSpeechTask(input) {
      const result = db
        .prepare(
          "UPDATE speech_tasks SET status=?,result=?,updated_at=? WHERE request_id=? AND status='running'",
        )
        .run(input.status, input.result, Date.now(), input.requestId);
      if (result.changes !== 1) fail('speech-task-unconfirmed', '语音结果未确认');
    },
    getSpeechTask(requestId) {
      return (
        (db
          .prepare(
            'SELECT request_id AS requestId,kind,status,input,result,created_at AS createdAt,updated_at AS updatedAt FROM speech_tasks WHERE request_id=?',
          )
          .get(requestId) as unknown as SpeechTask | null) ?? null
      );
    },
    recoverSpeechTasks() {
      db.prepare(
        "UPDATE speech_tasks SET status='unknown',updated_at=? WHERE status='running'",
      ).run(Date.now());
    },
    listSpeechCache() {
      return db
        .prepare(
          'SELECT cache_key AS cacheKey,bytes,used_at AS usedAt,format FROM speech_cache ORDER BY used_at ASC',
        )
        .all() as unknown as ReturnType<SyncSpeechStore['listSpeechCache']>;
    },
    saveSpeechCache(entry) {
      db.prepare(
        'INSERT INTO speech_cache(cache_key,bytes,used_at,format) VALUES(?,?,?,?) ON CONFLICT(cache_key) DO UPDATE SET bytes=excluded.bytes,used_at=excluded.used_at,format=excluded.format',
      ).run(entry.cacheKey, entry.bytes, entry.usedAt, entry.format ?? 'mp3');
    },
    removeSpeechCache(key) {
      db.prepare('DELETE FROM speech_cache WHERE cache_key=?').run(key);
    },
  };
}
