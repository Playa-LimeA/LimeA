import type { CharacterState } from '../../shared/contracts/characters.ts';

export interface CharacterStore {
  getCharacterState(): Promise<CharacterState | null>;
  saveCharacterState(input: {
    expectedRevision: number;
    state: CharacterState;
  }): Promise<CharacterState>;
}
