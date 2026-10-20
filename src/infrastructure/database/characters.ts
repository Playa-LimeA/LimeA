import type { DatabaseSync } from 'node:sqlite';
import type { CharacterStore } from '../../application/ports/character-store.ts';
import { characterStateSchema } from '../../shared/contracts/characters.ts';
import { fail } from './errors.ts';

export function createCharacterRepositories(db: DatabaseSync): {
  [K in keyof CharacterStore]: (
    ...args: Parameters<CharacterStore[K]>
  ) => Awaited<ReturnType<CharacterStore[K]>>;
} {
  const getCharacterState = () => {
    const row = db.prepare('SELECT payload FROM character_settings WHERE singleton=1').get();
    return row ? characterStateSchema.parse(JSON.parse(String(row['payload']))) : null;
  };
  return {
    getCharacterState,
    saveCharacterState(input) {
      const state = characterStateSchema.parse(input.state);
      if (state.revision !== input.expectedRevision + 1)
        fail('character-settings-invalid', '角色配置版本无效');
      db.exec('BEGIN IMMEDIATE');
      try {
        if ((getCharacterState()?.revision ?? 0) !== input.expectedRevision)
          fail('character-settings-conflict', '角色配置已变化，请重新加载');
        db.prepare(
          'INSERT INTO character_settings(singleton,payload) VALUES(1,?) ON CONFLICT(singleton) DO UPDATE SET payload=excluded.payload',
        ).run(JSON.stringify(state));
        db.exec('COMMIT');
        return state;
      } catch (error) {
        if (db.isTransaction) db.exec('ROLLBACK');
        throw error;
      }
    },
  };
}
