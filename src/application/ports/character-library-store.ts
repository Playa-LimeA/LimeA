import type {
  CharacterSummary,
  CharacterRuntime,
  CharacterSnapshot,
  ConversationCharacter,
  CharacterReference,
  CharacterAvatarRecord,
} from '../../shared/contracts/character-library.ts';

export interface StoredCharacterRevision {
  summary: CharacterSummary;
  runtime: CharacterRuntime;
  archive: Uint8Array;
}
export interface CharacterLibraryStore {
  initializeCharacterLibrary(input: StoredCharacterRevision[]): Promise<void>;
  listCharacters(): Promise<CharacterSummary[]>;
  getCharacterAvatars(references: CharacterReference[]): Promise<CharacterAvatarRecord[]>;
  getCharacterRevision(input: {
    characterId: string;
    revision?: number;
  }): Promise<StoredCharacterRevision | null>;
  saveCharacterRevision(
    input: StoredCharacterRevision & { expectedRevision: number },
  ): Promise<void>;
  deleteCharacter(characterId: string): Promise<void>;
  getConversationCharacter(sessionId: string): Promise<ConversationCharacter>;
  upgradeConversationCharacter(input: {
    sessionId: string;
    expectedRevision: number;
  }): Promise<ConversationCharacter>;
  getRunCharacter(runId: string): Promise<CharacterSnapshot>;
}
