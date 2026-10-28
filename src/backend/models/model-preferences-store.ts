import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import {
  DEFAULT_MODEL_PREFERENCES,
  modelPreferencesSchema,
  type ModelPreferences,
} from '../../shared/contracts/model-preferences.ts';

/** 后台是偏好设置唯一写入者；更改通过原子替换持久化。 */
export function createModelPreferencesStore(filePath: string) {
  let pending: Promise<void> = Promise.resolve();
  let closed = false;
  async function read(): Promise<ModelPreferences> {
    let raw: string;
    try {
      raw = await readFile(filePath, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT')
        return { ...DEFAULT_MODEL_PREFERENCES };
      throw error;
    }
    return modelPreferencesSchema.parse(JSON.parse(raw));
  }
  return {
    async get() {
      await pending;
      return read();
    },
    save(input: unknown): Promise<ModelPreferences> {
      if (closed) return Promise.reject(new Error('model-preferences-closed'));
      const result = pending.then(async () => {
        const value = modelPreferencesSchema.parse(input);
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
