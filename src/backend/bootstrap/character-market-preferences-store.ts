import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import {
  characterMarketPreferencesSchema,
  DEFAULT_CHARACTER_MARKET_PREFERENCES,
  type CharacterMarketPreferences,
} from '../../shared/contracts/character-market.ts';

/** 角色商店下载源偏好；后台独占写入，读取失败时由调用方回退到 GitHub。 */
export function createCharacterMarketPreferencesStore(filePath: string) {
  let pending: Promise<void> = Promise.resolve();
  let closed = false;
  async function read(): Promise<CharacterMarketPreferences> {
    let raw: string;
    try {
      raw = await readFile(filePath, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT')
        return { ...DEFAULT_CHARACTER_MARKET_PREFERENCES };
      throw error;
    }
    return characterMarketPreferencesSchema.parse(JSON.parse(raw));
  }
  return {
    async get() {
      await pending;
      return read();
    },
    save(input: unknown): Promise<CharacterMarketPreferences> {
      if (closed) return Promise.reject(new Error('character-market-preferences-closed'));
      const result = pending.then(async () => {
        const value = characterMarketPreferencesSchema.parse(input);
        const temporary = `${filePath}.${randomUUID()}.tmp`;
        try {
          await mkdir(dirname(filePath), { recursive: true });
          await writeFile(temporary, JSON.stringify(value), { encoding: 'utf8', mode: 0o600 });
          await rename(temporary, filePath);
        } catch (error) {
          await rm(temporary, { force: true }).catch(() => {});
          throw error;
        }
        return value;
      });
      pending = result.then(
        () => undefined,
        () => undefined,
      );
      return result;
    },
    async dispose() {
      closed = true;
      await pending;
    },
  };
}
