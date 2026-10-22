import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import {
  askSettingsSchema,
  DEFAULT_ASK_SETTINGS,
  type AskSettings,
} from '../../shared/contracts/tools/ask.ts';

export class AskSettingsStoreError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = 'AskSettingsStoreError';
  }
}

// 主进程维护设置文件；后台每次创建问题时读取并保存时限快照。
export function createAskSettingsStore(options: { filePath: string }) {
  let acceptingMutations = true;
  let pendingMutations: Promise<void> = Promise.resolve();

  const read = async (): Promise<AskSettings> => {
    let raw: string;
    try {
      raw = await readFile(options.filePath, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { ...DEFAULT_ASK_SETTINGS };
      throw new AskSettingsStoreError('ask-read-failed', '无法读取询问设置');
    }
    try {
      return askSettingsSchema.parse(JSON.parse(raw));
    } catch {
      throw new AskSettingsStoreError('ask-corrupt', '询问设置无法识别');
    }
  };

  const write = async (settings: AskSettings): Promise<void> => {
    const temporaryPath = `${options.filePath}.${randomUUID()}.tmp`;
    try {
      await mkdir(dirname(options.filePath), { recursive: true });
      await writeFile(temporaryPath, JSON.stringify(settings), { encoding: 'utf8', mode: 0o600 });
      await rename(temporaryPath, options.filePath);
    } catch {
      await rm(temporaryPath, { force: true }).catch(() => {});
      throw new AskSettingsStoreError('ask-write-failed', '无法保存询问设置');
    }
  };

  function mutate(operation: () => Promise<AskSettings>): Promise<AskSettings> {
    if (!acceptingMutations) {
      return Promise.reject(new AskSettingsStoreError('ask-store-closed', '询问设置存储正在关闭'));
    }
    const result = pendingMutations.then(operation);
    pendingMutations = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  return {
    async get(): Promise<AskSettings> {
      await pendingMutations;
      return read();
    },
    save(input: unknown): Promise<AskSettings> {
      return mutate(async () => {
        const parsed = askSettingsSchema.safeParse(input);
        if (!parsed.success)
          throw new AskSettingsStoreError('invalid-ask-settings', '询问设置字段无效');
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
