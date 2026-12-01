import { randomUUID } from 'node:crypto';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import {
  appearanceSettingsSchema,
  type AppearanceSettings,
} from '../../shared/contracts/appearance.ts';
import {
  AppearanceSettingsStoreError,
  readAppearanceSettings,
} from '../../infrastructure/filesystem/appearance-settings.ts';
import type { CompleteFirstLaunchInput } from '../../shared/contracts/first-launch.ts';

// 主进程是外观设置文件的唯一写入者。
export function createAppearanceSettingsStore(options: { filePath: string }) {
  let acceptingMutations = true;
  let pendingMutations: Promise<void> = Promise.resolve();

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

  const save = async (input: unknown): Promise<AppearanceSettings> => {
    const parsed = appearanceSettingsSchema.safeParse(input);
    if (!parsed.success)
      throw new AppearanceSettingsStoreError('invalid-appearance-settings', '外观设置字段无效');
    await write(parsed.data);
    return parsed.data;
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
      return readAppearanceSettings(options.filePath);
    },
    save(input: unknown): Promise<AppearanceSettings> {
      return mutate(() => save(input));
    },
    patch(input: NonNullable<CompleteFirstLaunchInput['appearance']>) {
      return mutate(async () => {
        const current = await readAppearanceSettings(options.filePath);
        return save({
          ...current,
          accentColorId: input.accentColorId ?? current.accentColorId,
          processDensity: input.processDensity ?? current.processDensity,
          processAnimation: input.processAnimation ?? current.processAnimation,
        });
      });
    },
    dispose(): Promise<void> {
      acceptingMutations = false;
      return pendingMutations;
    },
  };
}
