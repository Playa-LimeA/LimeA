import { createHash } from 'node:crypto';
import { teamDirectPrefix } from '../../shared/contracts/team-direct.ts';

export function teamDirectSessionId(characterId: string): string {
  return teamDirectPrefix + createHash('sha256').update(characterId).digest('hex');
}
