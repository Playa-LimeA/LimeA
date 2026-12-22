import type { WorldTransfer } from '../../ports/game-store.ts';
import { GameCenterError } from '../kernel/model-calls.ts';
import { book, type Business } from './commissions.ts';

export function spend(
  s: Business,
  transfers: WorldTransfer[],
  id: string,
  kind: string,
  to: string,
  yuan: number,
  label: string,
  reference?: string,
  day = s.day,
) {
  if (s.closed || !Number.isSafeInteger(yuan) || yuan <= 0 || yuan > s.cash - s.market.held)
    throw new GameCenterError('game-rule');
  book(s, day, label, -yuan);
  transfers.push({
    id,
    kind,
    from: 'company',
    to,
    day,
    amount: yuan * 100,
    ...(reference ? { reference } : {}),
  });
}
