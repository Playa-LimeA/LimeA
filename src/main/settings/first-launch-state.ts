import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { FirstLaunchState } from '../../shared/contracts/first-launch.ts';
import { interfaceLanguageSchema } from '../../shared/contracts/interface-language.ts';

const stateSchema = z.discriminatedUnion('status', [
  z.strictObject({ version: z.literal(1), status: z.enum(['pending', 'skipped']) }),
  z.strictObject({
    version: z.literal(1),
    status: z.literal('completed'),
    interfaceLanguage: interfaceLanguageSchema.optional(),
  }),
]);
type FinishedState = Extract<FirstLaunchState, { status: 'completed' }> | { status: 'skipped' };

export class FirstLaunchError extends Error {
  readonly code: string;

  constructor(code: string, message: string, cause?: unknown) {
    super(message, { cause });
    this.code = code;
  }
}

function missing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === 'ENOENT';
}

export async function openFirstLaunchState(userData: string) {
  const settingsDirectory = join(userData, 'settings');
  const filePath = join(settingsDirectory, 'first-launch.json');
  let state: FirstLaunchState;

  async function write(next: FinishedState | { status: 'pending' }): Promise<void> {
    const temporary = `${filePath}.${randomUUID()}.tmp`;
    try {
      await mkdir(settingsDirectory, { recursive: true });
      await writeFile(temporary, JSON.stringify({ version: 1, ...next }), {
        encoding: 'utf8',
        mode: 0o600,
        flag: 'wx',
        flush: true,
      });
      await rename(temporary, filePath);
      state = next;
    } catch (error) {
      await rm(temporary, { force: true }).catch(() => {});
      throw new FirstLaunchError('first-launch-state-write-failed', '无法保存首次配置状态', error);
    }
  }

  async function read(): Promise<FirstLaunchState | undefined> {
    try {
      const { version: _version, ...saved } = stateSchema.parse(
        JSON.parse(await readFile(filePath, 'utf8')),
      );
      return saved;
    } catch (error) {
      if (missing(error)) return undefined;
      throw new FirstLaunchError('first-launch-state-read-failed', '无法读取首次配置状态', error);
    }
  }

  async function hasExistingData() {
    const paths = [
      join(userData, 'storage', 'limea.sqlite'),
      ...['user-profile.json', 'avatar.png', 'appearance.json', 'model-profile.json'].map((name) =>
        join(settingsDirectory, name),
      ),
    ];
    for (const path of paths) {
      try {
        if ((await stat(path)).isFile()) return true;
      } catch (error) {
        if (!missing(error))
          throw new FirstLaunchError(
            'first-launch-state-read-failed',
            '无法检查已有用户数据',
            error,
          );
      }
    }
    return false;
  }

  const saved = await read();
  if (saved) state = saved;
  else if (await hasExistingData()) state = { status: 'existing' };
  else await write({ status: 'pending' });

  return {
    get: (): FirstLaunchState => ({ ...state }),
    async finish(next: FinishedState): Promise<FirstLaunchState> {
      if (state.status === 'pending') await write(next);
      return { ...state };
    },
  };
}
