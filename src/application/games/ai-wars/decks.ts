import { randomUUID } from 'node:crypto';
import type { GameStore } from '../../ports/game-store.ts';
import type { GameCenterResponse } from '../../../shared/contracts/game-center.ts';
import type { DeckRequest, SavedDeck } from '../../../shared/games/ai-wars/decks.ts';
import { validateList } from '../../../shared/games/ai-wars/catalog.ts';
import { book } from '../../../shared/games/ai-wars/engine.ts';
import { GameCenterError } from '../kernel/model-calls.ts';

export async function requestDecks(
  store: Pick<GameStore, 'listAiWarsDecks' | 'saveAiWarsDeck' | 'deleteAiWarsDeck'>,
  input: DeckRequest,
): Promise<GameCenterResponse> {
  if (input.action === 'list') return { op: 'ai-wars-decks', decks: await store.listAiWarsDecks() };
  if (input.action === 'delete') {
    return (await store.deleteAiWarsDeck(input.id, input.revision))
      ? { op: 'ai-wars-deleted' }
      : { op: 'ai-wars-conflict' };
  }
  const { hero, name, cards, previous } = input;
  if (validateList(hero, cards, book, true)) throw new GameCenterError('game-invalid-request');
  const deck: SavedDeck = {
    hero,
    name,
    cards,
    id: previous?.id ?? randomUUID(),
    revision: (previous?.revision ?? 0) + 1,
    updatedAt: Date.now(),
  };
  return (await store.saveAiWarsDeck(deck))
    ? { op: 'ai-wars-saved', deck }
    : { op: 'ai-wars-conflict' };
}
