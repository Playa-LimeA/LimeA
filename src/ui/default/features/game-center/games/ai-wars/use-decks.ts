import { useEffect, useState } from 'react';
import type { SavedDeck } from '@/shared/games/ai-wars/decks';
import type { GamePageProps } from '../../game-registry';

export function useDecks(services: GamePageProps['services'], enabled: boolean) {
  const [decks, setDecks] = useState<SavedDeck[]>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!enabled || decks || failed) return;
    let active = true;
    void services.gameCenterRequest({ op: 'ai-wars-decks', input: { action: 'list' } }).then(
      (reply) => {
        if (!active) return;
        if (reply.op === 'ai-wars-decks') setDecks(reply.decks);
        else setFailed(true);
      },
      () => {
        if (active) setFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, [services, enabled, decks, failed]);
  return {
    decks,
    failed,
    setDecks,
    retry() {
      setFailed(false);
      setDecks(undefined);
    },
  };
}
