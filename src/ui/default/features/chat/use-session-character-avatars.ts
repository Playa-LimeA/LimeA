import { useEffect, useMemo, useRef, useState } from 'react';
import type { ChatSession } from '../../../../shared/contracts/chat';
import {
  BLANK_CHARACTER_ID,
  CHARACTER_AVATAR_BATCH_SIZE,
  characterAvatarKey,
  type CharacterLibraryApi,
  type CharacterReference,
  type CharacterSummary,
} from '../../../../shared/contracts/character-library';
import type { CharacterAvatar } from '../../../../shared/contracts/characters';

export function useSessionCharacterAvatars(
  services: Pick<CharacterLibraryApi, 'characterLibrary'>,
  sessions: ChatSession[],
  archivedSessions: ChatSession[],
  characters: CharacterSummary[],
) {
  const required = useMemo(
    () =>
      JSON.stringify([
        ...new Map(
          [...sessions, ...archivedSessions].flatMap((session) => {
            if (
              !session.characterId ||
              session.characterId === BLANK_CHARACTER_ID ||
              !session.characterRevision
            )
              return [];
            const ref = { characterId: session.characterId, revision: session.characterRevision };
            return [[characterAvatarKey(ref), ref] as const];
          }),
        ).values(),
      ]),
    [sessions, archivedSessions],
  );
  const cache = useRef(new Map<string, CharacterAvatar | null>());
  const [avatars, setAvatars] = useState<ReadonlyMap<string, CharacterAvatar | null>>(new Map());
  useEffect(() => {
    let alive = true;
    const refs = JSON.parse(required) as CharacterReference[];
    const keys = new Set(refs.map(characterAvatarKey));
    for (const key of cache.current.keys()) if (!keys.has(key)) cache.current.delete(key);
    // 复用已载入的同修订头像；历史会话始终按绑定修订读取，不套用角色库的最新版。
    for (const character of characters) {
      const key = characterAvatarKey(character);
      if (keys.has(key)) cache.current.set(key, character.avatar);
    }
    const publish = () => {
      if (alive) setAvatars(new Map(cache.current));
    };
    publish();
    const missing = refs.filter((ref) => !cache.current.has(characterAvatarKey(ref)));
    void (async () => {
      for (
        let offset = 0;
        alive && offset < missing.length;
        offset += CHARACTER_AVATAR_BATCH_SIZE
      ) {
        const batch = missing.slice(offset, offset + CHARACTER_AVATAR_BATCH_SIZE);
        try {
          const records = await services.characterLibrary({ type: 'avatars', references: batch });
          if (!alive) return;
          const requested = new Set(batch.map(characterAvatarKey));
          if (
            records.length !== requested.size ||
            records.some((record) => !requested.delete(characterAvatarKey(record)))
          )
            throw new Error('character-avatar-identity-mismatch');
          for (const record of records)
            cache.current.set(characterAvatarKey(record), record.avatar);
          publish();
        } catch {
          // 头像属于列表增强；读取失败显示会话图标，后续绑定或角色更新时再核对。
        }
      }
    })();
    return () => {
      alive = false;
    };
  }, [services, required, characters]);
  return avatars;
}
