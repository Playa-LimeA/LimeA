import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import {
  DEFAULT_MORNING_BRIEF_SETTINGS,
  morningBriefSettingsSchema,
  type MorningBriefSettings,
} from '../../shared/contracts/automations.ts';

export class MorningBriefSettingsStoreError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = 'MorningBriefSettingsStoreError';
  }
}

// 主进程维护晨报全局设置文件；后台每次执行天气搜索前实时复核持久化授权。
export function createMorningBriefSettingsStore(options: { filePath: string }) {
  let acceptingMutations = true;
  let pendingMutations: Promise<void> = Promise.resolve();

  const read = async (): Promise<MorningBriefSettings> => {
    let raw: string;
    try {
      raw = await readFile(options.filePath, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT')
        return { ...DEFAULT_MORNING_BRIEF_SETTINGS };
      throw new MorningBriefSettingsStoreError('morning-brief-read-failed', '无法读取晨报设置');
    }
    try {
      return morningBriefSettingsSchema.parse(JSON.parse(raw));
    } catch {
      throw new MorningBriefSettingsStoreError('morning-brief-corrupt', '晨报设置无法识别');
    }
  };

  const write = async (settings: MorningBriefSettings): Promise<void> => {
    const temporaryPath = `${options.filePath}.${randomUUID()}.tmp`;
    try {
      await mkdir(dirname(options.filePath), { recursive: true });
      await writeFile(temporaryPath, JSON.stringify(settings), { encoding: 'utf8', mode: 0o600 });
      await rename(temporaryPath, options.filePath);
    } catch {
      await rm(temporaryPath, { force: true }).catch(() => {});
      throw new MorningBriefSettingsStoreError('morning-brief-write-failed', '无法保存晨报设置');
    }
  };

  function mutate(operation: () => Promise<MorningBriefSettings>): Promise<MorningBriefSettings> {
    if (!acceptingMutations) {
      return Promise.reject(
        new MorningBriefSettingsStoreError('morning-brief-store-closed', '晨报设置存储正在关闭'),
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
    async get(): Promise<MorningBriefSettings> {
      await pendingMutations;
      return read();
    },
    save(input: unknown): Promise<MorningBriefSettings> {
      return mutate(async () => {
        const parsed = morningBriefSettingsSchema.safeParse(input);
        if (!parsed.success)
          throw new MorningBriefSettingsStoreError(
            'invalid-morning-brief-settings',
            '晨报设置字段无效',
          );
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
