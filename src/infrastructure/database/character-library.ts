import { closeUnavailableTeamWork } from './team-work-notices.ts';
import { suspendUnavailableSchedules } from './team-automations.ts';
import { withdrawTeamOnboarding } from './team-onboarding.ts';
import { isTeamDirectSession } from '../../shared/contracts/team-direct.ts';
import { isTeamGroupSessionId } from '../../shared/contracts/team-group-session.ts';
import type { DatabaseSync } from 'node:sqlite';
import { teamDirectSessionId } from '../../application/conversations/team-direct-session.ts';
import type {
  CharacterLibraryStore,
  StoredCharacterRevision,
} from '../../application/ports/character-library-store.ts';
import {
  BLANK_CHARACTER_ID,
  characterAvatarReferencesSchema,
  characterAvatarKey,
  type CharacterSnapshot,
  type CharacterSummary,
  type CharacterRuntime,
} from '../../shared/contracts/character-library.ts';
import { characterAvatarSchema } from '../../shared/contracts/characters.ts';
import { activateWorldbook } from '../../shared/contracts/character-worldbook.ts';
import { transaction } from './repositories.ts';
import { fail } from './errors.ts';

export function createCharacterLibraryRepositories(
  db: DatabaseSync,
  groups?: {
    isTeamGroupSession(sessionId: string): boolean;
    onDeleted(characterId: string): void;
    onInstalled(characterId: string): void;
  },
): {
  [K in keyof CharacterLibraryStore]: (
    ...args: Parameters<CharacterLibraryStore[K]>
  ) => Awaited<ReturnType<CharacterLibraryStore[K]>>;
} & {
  admitCharacter(input: {
    sessionId: string;
    runId: string;
    content: string;
    characterId?: string | undefined;
    source?: string | undefined;
  }): void;
  checkCharacterRetry(runId: string, characterId: string | undefined): void;
} {
  const available = !!db
    .prepare("SELECT 1 FROM sqlite_master WHERE name='character_library'")
    .get();
  const get = (
    characterId: string,
    revision?: number,
    includeArchive = false,
  ): StoredCharacterRevision | null => {
    const row = db
      .prepare(
        `SELECT r.summary,r.runtime${includeArchive ? ',r.archive' : ''} FROM character_revisions r JOIN character_library c USING(character_id) WHERE r.character_id=? AND r.revision=coalesce(?,c.latest_revision)`,
      )
      .get(characterId, revision ?? null);
    return row
      ? {
          summary: JSON.parse(String(row['summary'])) as CharacterSummary,
          runtime: JSON.parse(String(row['runtime'])) as CharacterRuntime,
          archive: row['archive'] as Uint8Array,
        }
      : null;
  };
  const insert = (input: StoredCharacterRevision) => {
    const { characterId, revision } = input.summary;
    db.prepare(
      'INSERT INTO character_library VALUES(?,?) ON CONFLICT(character_id) DO UPDATE SET latest_revision=excluded.latest_revision',
    ).run(characterId, revision);
    db.prepare('INSERT INTO character_revisions VALUES(?,?,?,?,?)').run(
      characterId,
      revision,
      JSON.stringify(input.summary),
      JSON.stringify(input.runtime),
      input.archive,
    );
  };
  const binding = (sessionId: string) => {
    if (!db.prepare('SELECT 1 FROM sessions WHERE session_id=?').get(sessionId))
      fail('session-missing', '会话不存在');
    return db.prepare('SELECT * FROM conversation_characters WHERE session_id=?').get(sessionId);
  };
  const getConversationCharacter = (sessionId: string) => {
    const row = binding(sessionId);
    const characterId = String(row?.['character_id'] ?? BLANK_CHARACTER_ID);
    const selected =
      get(characterId, Number(row?.['revision'] ?? 1)) ?? fail('character-missing', '角色不存在');
    return {
      character: selected.summary,
      latestRevision: get(characterId)!.summary.revision,
      activatedEntryIds: JSON.parse(String(row?.['activated'] ?? '[]')) as string[],
    };
  };
  return {
    initializeCharacterLibrary(input) {
      transaction(db, () => {
        if (db.prepare('SELECT 1 FROM character_library_state').get()) return;
        for (const revision of input) insert(revision);
        db.prepare('INSERT INTO character_library_state VALUES(1)').run();
      });
    },
    listCharacters() {
      return db
        .prepare(
          'SELECT r.summary FROM character_library c JOIN character_revisions r ON c.character_id=r.character_id AND c.latest_revision=r.revision ORDER BY c.character_id',
        )
        .all()
        .map((row) => JSON.parse(String(row['summary'])) as CharacterSummary);
    },
    getCharacterAvatars(value) {
      const references = [
        ...new Map(
          characterAvatarReferencesSchema.parse(value).map((ref) => [characterAvatarKey(ref), ref]),
        ).values(),
      ];
      if (!available) return references.map((ref) => ({ ...ref, avatar: null }));
      // 只读取小型头像字段；不将角色正文、封面和压缩包带入侧栏查询。
      const rows = db
        .prepare(
          `SELECT character_id AS characterId, revision, json_extract(summary, '$.avatar') AS avatar
         FROM character_revisions WHERE (character_id, revision) IN (${references.map(() => '(?, ?)').join(',')})`,
        )
        .all(...references.flatMap((ref) => [ref.characterId, ref.revision]));
      const avatars = new Map(
        rows.map((row) => [
          characterAvatarKey({
            characterId: String(row['characterId']),
            revision: Number(row['revision']),
          }),
          row['avatar'] == null
            ? null
            : characterAvatarSchema.parse(JSON.parse(String(row['avatar']))),
        ]),
      );
      return references.map((ref) => ({
        ...ref,
        avatar: avatars.get(characterAvatarKey(ref)) ?? null,
      }));
    },
    getCharacterRevision: (input) => get(input.characterId, input.revision, true),
    checkCharacterRetry(runId, characterId) {
      if (!available || !characterId) return;
      const row = db
        .prepare(
          "SELECT json_extract(snapshot,'$.characterId') AS characterId FROM run_characters WHERE run_id=?",
        )
        .get(runId);
      if (row && row['characterId'] !== characterId)
        fail('request-key-conflict', '重复请求的角色选择不一致');
    },
    saveCharacterRevision(input) {
      transaction(db, () => {
        const current = get(input.summary.characterId);
        if (
          (current?.summary.revision ?? 0) !== input.expectedRevision ||
          input.summary.revision !== input.expectedRevision + 1
        )
          fail('character-conflict', '角色版本已变化，请重新加载');
        if (current?.summary.builtin) fail('character-readonly', '内置角色内容不可覆盖');
        insert(input);
        if (!current) {
          // 重装同一身份时恢复它原有的私聊。普通会话保留删除时的空白角色绑定。
          const { characterId, revision } = input.summary;
          db.prepare(
            "UPDATE conversation_characters SET character_id=?,revision=?,activated='[]' WHERE session_id=? AND character_id=?",
          ).run(characterId, revision, teamDirectSessionId(characterId), BLANK_CHARACTER_ID);
          groups?.onInstalled(characterId);
        }
      });
    },
    deleteCharacter(characterId) {
      if (characterId === BLANK_CHARACTER_ID) fail('character-required', '默认空白角色不能删除');
      transaction(db, () => {
        if (
          db
            .prepare(
              "SELECT r.session_id FROM runs r JOIN conversation_characters c USING(session_id) WHERE c.character_id=? AND r.status='running'",
            )
            .all(characterId)
            .some((row) => !groups?.isTeamGroupSession(String(row['session_id'])))
        )
          fail('session-busy', '角色仍有运行中的会话，请停止后重试');
        if (!get(characterId)) fail('character-missing', '角色不存在');
        withdrawTeamOnboarding(db, characterId, Date.now());
        db.prepare(
          "UPDATE conversation_characters SET character_id=?,revision=1,activated='[]' WHERE character_id=?",
        ).run(BLANK_CHARACTER_ID, characterId);
        // Retain request identity for deduplication, but discard deleted persona text.
        db.prepare(
          "UPDATE run_characters SET snapshot=json_object('characterId',json_extract(snapshot,'$.characterId'),'revision',json_extract(snapshot,'$.revision'),'worldbook',json('[]')) WHERE json_extract(snapshot,'$.characterId')=?",
        ).run(characterId);
        db.prepare('DELETE FROM character_library WHERE character_id=?').run(characterId);
        groups?.onDeleted(characterId);
        if (db.prepare("SELECT 1 FROM sqlite_schema WHERE name='automation_team_inputs'").get())
          suspendUnavailableSchedules(db, Date.now());
        closeUnavailableTeamWork(db);
      });
    },
    getConversationCharacter,
    upgradeConversationCharacter(input) {
      return transaction(db, () => {
        const current = getConversationCharacter(input.sessionId);
        if (current.character.revision !== input.expectedRevision)
          fail('character-conflict', '会话角色版本已变化');
        if (
          db
            .prepare("SELECT 1 FROM runs WHERE session_id=? AND status='running'")
            .get(input.sessionId)
        )
          fail('session-busy', '请等待当前回复结束后升级');
        const latest = get(current.character.characterId)!;
        const ids = new Set(latest.runtime.worldbook.map((e) => e.id));
        db.prepare(
          'UPDATE conversation_characters SET revision=?,activated=? WHERE session_id=?',
        ).run(
          latest.summary.revision,
          JSON.stringify(current.activatedEntryIds.filter((id) => ids.has(id))),
          input.sessionId,
        );
        return getConversationCharacter(input.sessionId);
      });
    },
    getRunCharacter(runId) {
      const row = db.prepare('SELECT snapshot FROM run_characters WHERE run_id=?').get(runId);
      if (!row) fail('character-snapshot-missing', '运行的角色快照不存在');
      return JSON.parse(String(row['snapshot'])) as CharacterSnapshot;
    },
    admitCharacter(input) {
      if (!available || !db.prepare('SELECT 1 FROM character_library_state').get()) return; // The backend initializes built-ins before accepting chat requests.
      let row = binding(input.sessionId);
      if (!row) {
        const selected =
          get(input.characterId ?? BLANK_CHARACTER_ID) ??
          fail('character-missing', '所选角色已删除，请重新选择');
        db.prepare(
          'INSERT INTO conversation_characters(session_id,character_id,revision) VALUES(?,?,?)',
        ).run(input.sessionId, selected.summary.characterId, selected.summary.revision);
        row = binding(input.sessionId)!;
      } else if (input.characterId && input.characterId !== row['character_id'])
        fail('character-bound', '会话已绑定角色，不能中途切换');
      const selected =
        get(String(row['character_id']), Number(row['revision'])) ??
        fail('character-missing', '会话角色不存在');
      const previous = JSON.parse(String(row['activated'])) as string[];
      const ids =
        input.source === 'command-notification'
          ? previous
          : activateWorldbook(selected.runtime.worldbook, input.content, previous);
      db.prepare('UPDATE conversation_characters SET activated=? WHERE session_id=?').run(
        JSON.stringify(ids),
        input.sessionId,
      );
      const snapshot: CharacterSnapshot = {
        ...selected.runtime,
        ...(isTeamDirectSession(input.sessionId) || isTeamGroupSessionId(input.sessionId)
          ? { name: selected.summary.name }
          : {}),
        characterId: selected.summary.characterId,
        revision: selected.summary.revision,
        worldbook: selected.runtime.worldbook.filter((e) => e.permanent || ids.includes(e.id)),
      };
      db.prepare('INSERT INTO run_characters VALUES(?,?)').run(
        input.runId,
        JSON.stringify(snapshot),
      );
    },
  };
}
