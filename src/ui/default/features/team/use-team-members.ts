import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { DesktopApi } from '../../../../shared/contracts/app';
import { BLANK_CHARACTER_ID } from '../../../../shared/contracts/character-library';
import { characterAvatarUrl } from '../../components/character-avatar';
import type { TeamPerson } from './team-conversations';

export function useTeamMembers(services: DesktopApi, active: boolean, memberIds?: string[]) {
  const [installed, setInstalled] = useState<TeamPerson[]>([]);
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const generation = useRef<symbol | null>(null);
  const refreshMembers = useCallback(async () => {
    if (!active) return null;
    const request = Symbol();
    generation.current = request;
    setLoadState('loading');
    try {
      const cards = await services.characterLibrary({ type: 'list' });
      if (request !== generation.current) return null;
      const people = cards
        .filter((card) => card.characterId !== BLANK_CHARACTER_ID)
        .map((card) => ({
          id: card.characterId,
          name: card.name,
          avatar: characterAvatarUrl({ mode: 'custom', avatar: card.avatar }),
          cover: card.cover,
        }));
      setInstalled(people);
      setLoadState('ready');
      return people;
    } catch {
      if (request === generation.current) setLoadState('failed');
      return null;
    }
  }, [active, services]);
  useEffect(() => {
    void refreshMembers();
    return () => {
      generation.current = null;
    };
  }, [refreshMembers]);

  const { members, candidates } = useMemo(() => {
    const joined = new Set(memberIds);
    return {
      members: installed.filter((person) => joined.has(person.id)),
      candidates: installed.filter((person) => !joined.has(person.id)),
    };
  }, [installed, memberIds]);
  return {
    members,
    candidates,
    emptyLibrary: !installed.length,
    loadState,
    reload: () => void refreshMembers(),
    refreshMembers,
  };
}
