import type { JsonValue } from '../../shared/contracts/json';

function isJsonObject(value: JsonValue | undefined): value is Record<string, JsonValue> {
  return value != null && typeof value === 'object' && !Array.isArray(value);
}

function isSafeAvatarUrl(value: string | null | undefined): value is string {
  if (!value) return false;
  return value.startsWith('data:image/') || value.startsWith('blob:');
}

export function extractTownResidentIds(value: JsonValue): ReadonlySet<string> {
  if (!isJsonObject(value) || !Array.isArray(value.residents)) return new Set();
  const ids = new Set<string>();
  for (const item of value.residents) {
    if (isJsonObject(item) && typeof item.characterId === 'string' && item.characterId.length > 0) {
      ids.add(item.characterId);
    }
  }
  return ids;
}

export function projectTownResidentAvatars(
  result: JsonValue,
  avatars: ReadonlyMap<string, string>,
  selectedCharacterId: string | null,
): JsonValue {
  if (!isJsonObject(result) || !Array.isArray(result.occupants)) return result;
  return {
    ...result,
    occupants: result.occupants.map((occupant) => {
      if (
        !isJsonObject(occupant) ||
        typeof occupant.characterId !== 'string' ||
        occupant.characterId === selectedCharacterId
      )
        return occupant;
      const avatar = avatars.get(occupant.characterId);
      return isSafeAvatarUrl(avatar) ? { ...occupant, avatar } : occupant;
    }),
  };
}

export function projectTownEventAvatars(
  result: JsonValue,
  avatars: ReadonlyMap<string, string>,
  residentIds: ReadonlySet<string>,
  selectedCharacterId: string | null = null,
  selectedCharacterAvatar: string | null = null,
): JsonValue {
  if (!isJsonObject(result) || !Array.isArray(result.events)) return result;
  return {
    ...result,
    events: result.events.map((event) => {
      if (!isJsonObject(event) || !Array.isArray(event.participants)) return event;
      return {
        ...event,
        participants: event.participants.map((participant) => {
          if (!isJsonObject(participant) || typeof participant.characterId !== 'string') {
            return participant;
          }
          const { avatar: _ignoredAvatar, ...rest } = participant;
          if (!residentIds.has(participant.characterId)) {
            return rest;
          }
          const avatar =
            participant.characterId === selectedCharacterId
              ? selectedCharacterAvatar
              : avatars.get(participant.characterId);
          return isSafeAvatarUrl(avatar) ? { ...rest, avatar } : rest;
        }),
      };
    }),
  };
}
