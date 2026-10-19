import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import {
  appearanceSettingsSchema,
  DEFAULT_APPEARANCE_SETTINGS,
  type AppearanceSettings,
} from '../../shared/contracts/appearance.ts';

export class AppearanceSettingsStoreError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = 'AppearanceSettingsStoreError';
  }
}

// 外观偏好是纯 UI 设置，主进程只负责持久化一份 JSON，不经过 harness 后端。
export function createAppearanceSettingsStore(options: { filePath: string }) {
  let acceptingMutations = true;
  let pendingMutations: Promise<void> = Promise.resolve();

  const read = async (): Promise<AppearanceSettings> => {
    let raw: string;
    try {
      raw = await readFile(options.filePath, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT')
        return { ...DEFAULT_APPEARANCE_SETTINGS };
      throw new AppearanceSettingsStoreError('appearance-read-failed', '无法读取外观设置');
    }
    try {
      return appearanceSettingsSchema.parse(JSON.parse(raw));
    } catch {
      throw new AppearanceSettingsStoreError('appearance-corrupt', '外观设置无法识别');
    }
  };

  const write = async (settings: AppearanceSettings): Promise<void> => {
    const temporaryPath = `${options.filePath}.${randomUUID()}.tmp`;
    try {
      await mkdir(dirname(options.filePath), { recursive: true });
      await writeFile(temporaryPath, JSON.stringify(settings), { encoding: 'utf8', mode: 0o600 });
      await rename(temporaryPath, options.filePath);
    } catch {
      await rm(temporaryPath, { force: true }).catch(() => {});
      throw new AppearanceSettingsStoreError('appearance-write-failed', '无法保存外观设置');
    }
  };

  function mutate(operation: () => Promise<AppearanceSettings>): Promise<AppearanceSettings> {
    if (!acceptingMutations) {
      return Promise.reject(
        new AppearanceSettingsStoreError('appearance-store-closed', '外观设置存储正在关闭'),
      );
    }
    const result = pendingMutations.then(operation);
    pendingMutations = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  return {
    async get(): Promise<AppearanceSettings> {
      await pendingMutations;
      return read();
    },
    save(input: unknown): Promise<AppearanceSettings> {
      return mutate(async () => {
        const parsed = appearanceSettingsSchema.safeParse(input);
        if (!parsed.success)
          throw new AppearanceSettingsStoreError('invalid-appearance-settings', '外观设置字段无效');
        await write(parsed.data);
        return parsed.data;
      });
    },
    dispose(): Promise<void> {
      acceptingMutations = false;
      return pendingMutations;
    },
  };
}
