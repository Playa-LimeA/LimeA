import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { z } from 'zod';
import type {
  ModelServiceChannel,
  ModelServiceVendor,
  ModelSettingsView,
} from '../../shared/contracts/chat.ts';
import type {
  GameCenterRequest,
  GameModelProfileOption,
  GameModelSelection,
} from '../../shared/contracts/game-center.ts';
import { canCallModelProfile } from '../../shared/models/model-endpoint.ts';

/**
 * 游戏中心的角色模型：角色 → 档案 + 模型。只影响游戏中心，与团队私聊的角色模型分开保存。
 */

const selectionSchema = z.strictObject({
  profileId: z.string().min(1).max(128),
  offeringId: z.string().min(1).max(256),
});
const fileSchema = z.strictObject({
  version: z.literal(1),
  characters: z
    .array(z.strictObject({ characterId: z.string().min(1).max(128), selection: selectionSchema }))
    .max(500),
  /** 剧本杀旁白音色档案；没有时不朗读旁白。 */
  narratorProfileId: z.string().min(1).max(128).optional(),
});
type StoredFile = z.infer<typeof fileSchema>;

export function createGameCenterModelStore(filePath: string) {
  let pending: Promise<unknown> = Promise.resolve();

  const read = async (): Promise<StoredFile> => {
    try {
      return fileSchema.parse(JSON.parse(await readFile(filePath, 'utf8')));
    } catch {
      // 文件不存在或损坏：按没有指定处理，不影响开局。
      return { version: 1, characters: [] };
    }
  };

  const write = async (value: StoredFile) => {
    const temporary = `${filePath}.${randomUUID()}.tmp`;
    try {
      await mkdir(dirname(filePath), { recursive: true });
      await writeFile(temporary, JSON.stringify(value), { encoding: 'utf8', mode: 0o600 });
      await rename(temporary, filePath);
    } catch (error) {
      await rm(temporary, { force: true }).catch(() => undefined);
      throw error;
    }
  };

  return {
    async getAll(): Promise<Record<string, GameModelSelection>> {
      await pending.catch(() => undefined);
      const value = await read();
      return Object.fromEntries(
        value.characters.map((entry) => [entry.characterId, entry.selection]),
      );
    },
    /** 写入一项；selection 为空时恢复默认。validate 抛错时不写入。 */
    set(
      characterId: string,
      selection: GameModelSelection | null,
      validate: (selection: GameModelSelection) => Promise<void>,
    ): Promise<void> {
      const task = pending.then(async () => {
        if (selection) await validate(selectionSchema.parse(selection));
        const value = await read();
        const characters = value.characters.filter((entry) => entry.characterId !== characterId);
        if (selection) characters.push({ characterId, selection });
        await write({ ...value, version: 1, characters });
      });
      pending = task.catch(() => undefined);
      return task;
    },
    async getNarrator(): Promise<string | null> {
      await pending.catch(() => undefined);
      return (await read()).narratorProfileId ?? null;
    },
    setNarrator(profileId: string | null): Promise<void> {
      const task = pending.then(async () => {
        const { narratorProfileId: _old, ...value } = await read();
        await write(profileId ? { ...value, narratorProfileId: profileId } : value);
      });
      pending = task.catch(() => undefined);
      return task;
    },
  };
}

export type GameCenterModelStore = ReturnType<typeof createGameCenterModelStore>;

function channelOf(
  catalog: readonly ModelServiceVendor[],
  providerId: string,
): ModelServiceChannel | undefined {
  return catalog
    .flatMap((vendor) => vendor.channels)
    .find((channel) => channel.providerId === providerId);
}

/** 列出每个档案里能调用的模型：名称、是否支持看图（目录能力加上档案里的开关）。 */
export function listGameModelOptions(
  view: ModelSettingsView,
  catalog: readonly ModelServiceVendor[],
): GameModelProfileOption[] {
  return view.profiles.flatMap((profile) => {
    const channel = channelOf(catalog, profile.providerId);
    const models = profile.models.flatMap((model) => {
      if (!canCallModelProfile(profile, channel, model.offeringId)) return [];
      const option = channel?.models.find((item) => item.offeringId === model.offeringId);
      if (!option) return [];
      return [
        {
          offeringId: model.offeringId,
          label: option.modelName,
          imageInput: option.supportsVision && model.metadata?.input?.image !== false,
        },
      ];
    });
    return models.length > 0 ? [{ profileId: profile.profileId, name: profile.name, models }] : [];
  });
}

/** 只保留仍然可用的指定；档案或模型被删掉的角色按当前聊天模型处理。 */
export function usableAssignments(
  assignments: Record<string, GameModelSelection>,
  options: readonly GameModelProfileOption[],
): Record<string, GameModelSelection> {
  return Object.fromEntries(
    Object.entries(assignments).filter(([, selection]) =>
      options.some(
        (profile) =>
          profile.profileId === selection.profileId &&
          profile.models.some((model) => model.offeringId === selection.offeringId),
      ),
    ),
  );
}

/**
 * 开局请求里的昵称和角色模型由主进程填入，不信任窗口传来的值。按 game 分支，
 * 保证每款游戏的请求仍交给它自己的服务；不是开局请求的原样返回。
 */
export function withTrustedCreateFields(
  input: GameCenterRequest,
  userName: string,
  usable: Record<string, GameModelSelection>,
  narratorProfileId?: string | null,
): GameCenterRequest {
  if (input.op !== 'game' || input.input.op !== 'create-match') return input;
  const models = (ids: readonly string[]) =>
    Object.fromEntries(ids.flatMap((id) => (usable[id] ? [[id, usable[id]]] : [])));
  switch (input.game) {
    case 'limea-world':
      if (input.input.op !== 'create-match') return input;
      return {
        ...input,
        input: {
          ...input.input,
          userName,
          models: models(
            input.input.assignments.flatMap((item) => (item.characterId ? [item.characterId] : [])),
          ),
        },
      };
    case 'draw-guess':
      if (input.input.op !== 'create-match') return input;
      return {
        ...input,
        input: { ...input.input, userName, models: models(input.input.characterIds) },
      };
    case 'werewolf':
      if (input.input.op !== 'create-match') return input;
      return {
        ...input,
        input: { ...input.input, userName, models: models(input.input.characterIds) },
      };
    case 'undercover':
      if (input.input.op !== 'create-match') return input;
      return {
        ...input,
        input: { ...input.input, userName, models: models(input.input.characterIds) },
      };
    case 'bluff-tavern':
      if (input.input.op !== 'create-match') return input;
      return {
        ...input,
        input: { ...input.input, userName, models: models(input.input.characterIds) },
      };
    case 'mystery-script':
      if (input.input.op !== 'create-match') return input;
      return {
        ...input,
        input: {
          ...input.input,
          userName,
          models: models(Object.values(input.input.cast)),
          narratorProfileId: narratorProfileId ?? null,
        },
      };
  }
}
