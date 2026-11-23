import { useEffect, useMemo, useState } from 'react';
import type { DesktopApi } from '../../../../shared/contracts/app';
import { BLANK_CHARACTER_ID } from '../../../../shared/contracts/character-library';
import { characterAvatarUrl } from '../../components/character-avatar';
import type { TeamPerson } from './team-conversations';

export function useTeamMembers(services: DesktopApi, active: boolean, memberIds?: string[]) {
  const [installed, setInstalled] = useState<TeamPerson[]>([]);
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!active) return;
    let current = true;
    setLoadState('loading');
    void services
      .characterLibrary({ type: 'list' })
      .then((cards) => {
        if (!current) return;
        setInstalled(
          cards
            .filter((card) => card.characterId !== BLANK_CHARACTER_ID)
            .map((card) => ({
              id: card.characterId,
              name: card.name,
              avatar: characterAvatarUrl({ mode: 'custom', avatar: card.avatar }),
              cover: card.cover,
            })),
        );
        setLoadState('ready');
      })
      .catch(() => {
        if (current) setLoadState('failed');
      });
    return () => {
      current = false;
    };
  }, [active, services, revision]);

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
    reload: () => setRevision((value) => value + 1),
  };
}
