import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import {
  DEFAULT_USER_PROFILE,
  type FirstLaunchProfileInput,
  userProfileSchema,
  type UserProfile,
} from '../../shared/contracts/user-profile.ts';

export class UserProfileStoreError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = 'UserProfileStoreError';
  }
}

export function createUserProfileStore(options: { filePath: string; avatarPath: string }) {
  let acceptingMutations = true;
  let pendingMutations: Promise<void> = Promise.resolve();

  const read = async (): Promise<UserProfile> => {
    let raw: string;
    try {
      raw = await readFile(options.filePath, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { ...DEFAULT_USER_PROFILE };
      throw new UserProfileStoreError('user-profile-read-failed', '无法读取本地用户信息');
    }
    try {
      return userProfileSchema.parse(JSON.parse(raw));
    } catch {
      throw new UserProfileStoreError('user-profile-corrupt', '本地用户信息无法识别');
    }
  };

  const write = async (profile: UserProfile): Promise<void> => {
    const temporaryPath = `${options.filePath}.${randomUUID()}.tmp`;
    try {
      await mkdir(dirname(options.filePath), { recursive: true });
      await writeFile(temporaryPath, JSON.stringify(profile), { encoding: 'utf8', mode: 0o600 });
      await rename(temporaryPath, options.filePath);
    } catch {
      await rm(temporaryPath, { force: true }).catch(() => {});
      throw new UserProfileStoreError('user-profile-write-failed', '无法保存本地用户信息');
    }
  };

  const save = async (input: unknown): Promise<UserProfile> => {
    const parsed = userProfileSchema.safeParse(input);
    if (!parsed.success)
      throw new UserProfileStoreError('invalid-user-profile', '用户信息字段无效');
    await write(parsed.data);
    return parsed.data;
  };

  // 头像只在这一层做二进制读写，避免依赖 Electron，node 测试可直接覆盖。
  const readAvatar = async (): Promise<Buffer | null> => {
    try {
      return await readFile(options.avatarPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw new UserProfileStoreError('user-avatar-read-failed', '无法读取本地头像');
    }
  };

  const writeAvatarData = async (data: Buffer): Promise<void> => {
    const temporaryPath = `${options.avatarPath}.${randomUUID()}.tmp`;
    try {
      await mkdir(dirname(options.avatarPath), { recursive: true });
      await writeFile(temporaryPath, data, { mode: 0o600 });
      await rename(temporaryPath, options.avatarPath);
    } catch {
      await rm(temporaryPath, { force: true }).catch(() => {});
      throw new UserProfileStoreError('user-avatar-write-failed', '无法保存本地头像');
    }
  };

  const removeAvatarFile = async (): Promise<void> => {
    try {
      await rm(options.avatarPath, { force: true });
    } catch {
      throw new UserProfileStoreError('user-avatar-remove-failed', '无法移除本地头像');
    }
  };

  function mutate<T>(operation: () => Promise<T>): Promise<T> {
    if (!acceptingMutations) {
      return Promise.reject(
        new UserProfileStoreError('user-profile-store-closed', '用户信息存储正在关闭'),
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
    async get(): Promise<UserProfile> {
      await pendingMutations;
      return read();
    },
    save(input: unknown): Promise<UserProfile> {
      return mutate(() => save(input));
    },
    patch(input: FirstLaunchProfileInput): Promise<UserProfile> {
      return mutate(async () => {
        const current = await read();
        const overrides = Object.entries(input).filter(([, value]) => value !== undefined);
        return overrides.length ? save({ ...current, ...Object.fromEntries(overrides) }) : current;
      });
    },
    async readAvatar(): Promise<Buffer | null> {
      await pendingMutations;
      return readAvatar();
    },
    writeAvatar(data: Buffer): Promise<void> {
      return mutate(() => writeAvatarData(data));
    },
    removeAvatar(): Promise<void> {
      return mutate(() => removeAvatarFile());
    },
    dispose(): Promise<void> {
      acceptingMutations = false;
      return pendingMutations;
    },
  };
}
