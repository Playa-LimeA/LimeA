import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { UsersRound, UserRound } from 'lucide-react';
import type { ChatSession } from '../../../../shared/contracts/chat';
import type { CharacterAvatar as Avatar } from '../../../../shared/contracts/characters';
import {
  BLANK_CHARACTER_ID,
  characterAvatarKey,
  type CharacterSummary,
} from '../../../../shared/contracts/character-library';
import { CharacterAvatar, characterAvatarUrl } from '../../components/character-avatar';
import { Select } from '../../components/ui/select';

export const ALL_SESSION_CHARACTERS = '*';

export function sessionCharacterId(session: ChatSession): string {
  return session.characterId || BLANK_CHARACTER_ID;
}

export function SessionCharacterFilter({
  sessions,
  allSessions,
  characters,
  avatars,
  value,
  onValueChange,
}: {
  sessions: ChatSession[];
  allSessions: ChatSession[];
  characters: CharacterSummary[];
  avatars: ReadonlyMap<string, Avatar | null>;
  value: string;
  onValueChange(value: string): void;
}) {
  const { t } = useTranslation('shell');
  const options = useMemo(() => {
    const library = new Map(characters.map((character) => [character.characterId, character]));
    const representatives = new Map<string, ChatSession>();
    const counts = new Map<string, number>();
    for (const session of allSessions) {
      const id = sessionCharacterId(session);
      const previous = representatives.get(id);
      if (!previous || session.updatedAt > previous.updatedAt) representatives.set(id, session);
    }
    for (const session of sessions) {
      const id = sessionCharacterId(session);
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    const label = (id: string) =>
      id === BLANK_CHARACTER_ID ? t('chat.noCharacterFilter') : (library.get(id)?.name ?? id);
    const names = new Map<string, number>();
    for (const id of representatives.keys()) names.set(label(id), (names.get(label(id)) ?? 0) + 1);
    const row = (name: string, count: number, avatar: Avatar | null, all = false) => (
      <span className="sidebar-character-option">
        <CharacterAvatar
          src={characterAvatarUrl({ mode: 'custom', avatar })}
          className="sidebar-character-avatar"
          fallback={all ? <UsersRound /> : <UserRound />}
        />
        <span className="sidebar-character-name" title={name}>
          {name}
        </span>
        <span className="sidebar-character-count" aria-hidden="true">
          {count}
        </span>
      </span>
    );
    return [
      {
        value: ALL_SESSION_CHARACTERS,
        label: row(t('chat.allCharactersFilter'), sessions.length, null, true),
      },
      ...[...representatives].map(([id, session]) => ({
        value: id,
        label: row(
          label(id),
          counts.get(id) ?? 0,
          id !== BLANK_CHARACTER_ID && session.characterRevision
            ? (avatars.get(
                characterAvatarKey({ characterId: id, revision: session.characterRevision }),
              ) ??
                library.get(id)?.avatar ??
                null)
            : null,
        ),
        description: (names.get(label(id)) ?? 0) > 1 ? id : undefined,
      })),
    ];
  }, [allSessions, sessions, characters, avatars, t]);
  return (
    <Select
      aria-label={t('chat.filterSessionsByCharacter')}
      className="sidebar-character-filter"
      contentClassName="sidebar-character-filter-menu"
      value={value}
      options={options}
      onValueChange={onValueChange}
    />
  );
}
