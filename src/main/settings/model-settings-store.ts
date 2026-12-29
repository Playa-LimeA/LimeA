import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { z } from 'zod';
import { getProvider } from '../../integrations/models/catalog.ts';
import type {
  ChatModelSettings,
  ModelApiProtocol,
  ModelProfileModel,
  ModelSettingsView,
  SaveModelSettingsInput,
} from '../../shared/contracts/chat';
import { modelMetadataSchema, normalizeModelMetadata } from '../../shared/models/model-metadata.ts';
import {
  teamReplyModelSelectionSchema,
  type TeamReplyModelSelection,
} from '../../shared/contracts/team-direct.ts';
import { teamMemberId } from '../../shared/contracts/team-messaging.ts';
import {
  isPluginModelId,
  parsePluginModelOfferingId,
} from '../../shared/contracts/plugin-model-providers.ts';

interface SecretStorage {
  isEncryptionAvailable(): boolean;
  encryptString(value: string): Buffer;
  decryptString(value: Buffer): string;
}

interface PersistedProfile {
  profileId: string;
  name: string;
  providerId: string;
  protocol: ModelApiProtocol;
  defaultOfferingId: string;
  models: ModelProfileModel[];
  encryptedApiKey: string;
  baseURL?: string;
}

interface PersistedPluginProfile {
  profileId: string;
  defaultOfferingId?: string | undefined;
}

interface PersistedModelSettings {
  version: 5;
  activeProfileId: string | null;
  activeOfferingId: string | null;
  profiles: PersistedProfile[];
  pluginProfiles?: PersistedPluginProfile[];
  teamReplyModels?: { characterId: string; selection: TeamReplyModelSelection }[];
}

const profileIdSchema = z.string().trim().min(1).max(128);
const nameSchema = z.string().trim().min(1).max(256);
const offeringIdSchema = z.string().trim().min(1).max(256);
const providerIdSchema = z.string().trim().min(1).max(256);
const modelProtocolSchema = z
  .enum(['chat-completions', 'anthropic', 'responses'])
  .default('chat-completions');
const modelParametersSchema = z
  .object({
    maxOutputTokens: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
    temperature: z.number().min(0).max(2).optional(),
  })
  .strict();
const legacyProfileModelSchema = z
  .object({
    offeringId: offeringIdSchema,
    settings: modelParametersSchema,
  })
  .strict();
const profileModelsSchema = z
  .array(legacyProfileModelSchema.extend({ metadata: modelMetadataSchema.optional() }).strict())
  .min(1);
const encryptedApiKeySchema = z
  .string()
  .min(1)
  .regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/);
const storedConnectionSchema = z
  .object({
    offeringId: offeringIdSchema,
    encryptedApiKey: encryptedApiKeySchema,
    baseURL: z.string().max(2048).optional(),
    settings: modelParametersSchema.optional(),
  })
  .strict();
const storedProfileSchema = z
  .object({
    profileId: profileIdSchema,
    name: nameSchema,
    providerId: providerIdSchema,
    protocol: modelProtocolSchema,
    defaultOfferingId: offeringIdSchema,
    models: profileModelsSchema,
    encryptedApiKey: encryptedApiKeySchema,
    baseURL: z.string().max(2048).optional(),
  })
  .strict();
const storedSettingsSchema = z.union([
  storedConnectionSchema.extend({ version: z.literal(1) }).strict(),
  z
    .object({
      version: z.literal(2),
      activeProfileId: profileIdSchema.nullable(),
      profiles: z.array(
        storedConnectionSchema.extend({ profileId: profileIdSchema, name: nameSchema }).strict(),
      ),
    })
    .strict(),
  z
    .object({
      version: z.literal(3),
      activeProfileId: profileIdSchema.nullable(),
      activeOfferingId: offeringIdSchema.nullable(),
      profiles: z.array(
        storedProfileSchema.extend({ models: z.array(legacyProfileModelSchema).min(1) }).strict(),
      ),
    })
    .strict(),
  z
    .object({
      version: z.literal(4),
      activeProfileId: profileIdSchema.nullable(),
      activeOfferingId: offeringIdSchema.nullable(),
      profiles: z.array(storedProfileSchema),
      teamReplyModels: z
        .array(
          z
            .object({ characterId: teamMemberId, selection: teamReplyModelSelectionSchema })
            .strict(),
        )
        .optional(),
    })
    .strict(),
  z
    .object({
      version: z.literal(5),
      activeProfileId: profileIdSchema.nullable(),
      activeOfferingId: offeringIdSchema.nullable(),
      profiles: z.array(storedProfileSchema),
      pluginProfiles: z
        .array(
          z
            .object({
              profileId: profileIdSchema.refine((id) => isPluginModelId(id)),
              defaultOfferingId: offeringIdSchema.refine((id) => isPluginModelId(id)).optional(),
            })
            .strict(),
        )
        .optional(),
      teamReplyModels: z
        .array(
          z
            .object({ characterId: teamMemberId, selection: teamReplyModelSelectionSchema })
            .strict(),
        )
        .optional(),
    })
    .strict(),
]);
const saveInputSchema = z
  .object({
    profileId: profileIdSchema.optional(),
    name: nameSchema.optional(),
    makeActive: z.boolean().optional(),
    providerId: providerIdSchema,
    protocol: modelProtocolSchema,
    defaultOfferingId: offeringIdSchema,
    models: profileModelsSchema,
    apiKey: z
      .string()
      .max(4096)
      .regex(/^[\x20-\x7e]*$/)
      .optional(),
    baseURL: z.string().max(2048).optional(),
  })
  .strict();

export class ModelSettingsError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = 'ModelSettingsError';
  }
}

function normalizeBaseURL(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed) return undefined;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new ModelSettingsError('invalid-model-settings', '接口地址无效');
  }
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new ModelSettingsError(
      'invalid-model-settings',
      '接口地址需使用 HTTP 或 HTTPS，且不能包含凭据或查询参数',
    );
  }
  return trimmed;
}

function normalizeParameters(
  value: z.infer<typeof modelParametersSchema> | undefined,
): ChatModelSettings {
  if (value === undefined) return {};
  return {
    ...(value.maxOutputTokens === undefined ? {} : { maxOutputTokens: value.maxOutputTokens }),
    ...(value.temperature === undefined ? {} : { temperature: value.temperature }),
  };
}

function normalizeProfileModel(model: {
  offeringId: string;
  settings: z.infer<typeof modelParametersSchema>;
  metadata?: z.infer<typeof modelMetadataSchema> | undefined;
}): ModelProfileModel {
  const metadata = normalizeModelMetadata(model.metadata);
  return {
    offeringId: model.offeringId,
    settings: normalizeParameters(model.settings),
    ...(metadata ? { metadata } : {}),
  };
}

function legacyProfileFields(
  value: z.infer<typeof storedConnectionSchema>,
  resolveProviderId?: (offeringId: string) => string | undefined,
) {
  const baseURL = normalizeBaseURL(value.baseURL);
  return {
    providerId: resolveProviderId?.(value.offeringId) ?? 'unavailable',
    protocol: 'chat-completions' as const,
    defaultOfferingId: value.offeringId,
    models: [{ offeringId: value.offeringId, settings: normalizeParameters(value.settings) }],
    encryptedApiKey: value.encryptedApiKey,
    ...(baseURL === undefined ? {} : { baseURL }),
  };
}

function isBailianPlanChat(providerId: string, protocol: ModelApiProtocol): boolean {
  return providerId === 'alibaba-token-plan-cn' && protocol === 'chat-completions';
}

// 拆分前省略地址的百炼中国站 Chat 档案实际使用千问域名。保留当时的地址，
// 防止目录升级后把旧密钥发给新主机。只在展示和调用时补全，不改写历史文件。
function savedBaseURL(profile: PersistedProfile): string | undefined {
  if (profile.baseURL || !isBailianPlanChat(profile.providerId, profile.protocol))
    return profile.baseURL;
  return 'https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1';
}

function toView(value: PersistedModelSettings | null): ModelSettingsView {
  const active = value?.profiles.find((profile) => profile.profileId === value.activeProfileId);
  const selectedModel = active?.models.find(
    (model) => model.offeringId === value?.activeOfferingId,
  );
  const isPluginActive = isPluginModelId(value?.activeProfileId);
  return {
    configured: selectedModel !== undefined,
    offeringId:
      selectedModel?.offeringId ?? (isPluginActive ? (value?.activeOfferingId ?? null) : null),
    baseURL: active ? (savedBaseURL(active) ?? null) : null,
    settings: { ...selectedModel?.settings },
    activeProfileId: value?.activeProfileId ?? null,
    profiles:
      value?.profiles.map((profile) => ({
        profileId: profile.profileId,
        name: profile.name,
        providerId: profile.providerId,
        protocol: profile.protocol,
        defaultOfferingId: profile.defaultOfferingId,
        models: profile.models.map(normalizeProfileModel),
        baseURL: savedBaseURL(profile) ?? null,
      })) ?? [],
  };
}

function validModelList(models: ModelProfileModel[], defaultOfferingId: string): boolean {
  const ids = new Set(models.map((model) => model.offeringId));
  return models.length > 0 && ids.size === models.length && ids.has(defaultOfferingId);
}

export function createModelSettingsStore(options: {
  filePath: string;
  storage: SecretStorage;
  resolveProviderId?: (offeringId: string) => string | undefined;
}) {
  let acceptingMutations = true;
  let pendingMutations: Promise<void> = Promise.resolve();
  let disposal: Promise<void> | undefined;

  // A failed write must not poison the queue or drop later accepted changes.
  function mutate<T>(operation: () => Promise<T>): Promise<T> {
    if (!acceptingMutations) {
      return Promise.reject(
        new ModelSettingsError('model-settings-disposed', '模型设置正在关闭，不能继续修改'),
      );
    }
    const result = pendingMutations.then(operation);
    pendingMutations = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  const read = async (): Promise<PersistedModelSettings | null> => {
    let raw: string;
    try {
      raw = await readFile(options.filePath, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw new ModelSettingsError('model-settings-read-failed', '无法读取本地模型设置');
    }
    try {
      const record = storedSettingsSchema.parse(JSON.parse(raw));
      if (record.version === 1) {
        return {
          version: 5,
          activeProfileId: 'legacy-default',
          activeOfferingId: record.offeringId,
          profiles: [
            {
              profileId: 'legacy-default',
              name: record.offeringId,
              ...legacyProfileFields(record, options.resolveProviderId),
            },
          ],
        };
      }
      const profiles =
        record.version === 2
          ? record.profiles.map((profile) => ({
              profileId: profile.profileId,
              name: profile.name,
              ...legacyProfileFields(profile, options.resolveProviderId),
            }))
          : record.profiles.map((profile) => {
              const baseURL = normalizeBaseURL(profile.baseURL);
              return {
                profileId: profile.profileId,
                name: profile.name,
                providerId: profile.providerId,
                protocol: profile.protocol,
                defaultOfferingId: profile.defaultOfferingId,
                models: profile.models.map(normalizeProfileModel),
                encryptedApiKey: profile.encryptedApiKey,
                ...(baseURL === undefined ? {} : { baseURL }),
              };
            });
      const ids = new Set(profiles.map((profile) => profile.profileId));
      const pluginActive = isPluginModelId(record.activeProfileId);
      if (
        ids.size !== profiles.length ||
        (record.activeProfileId !== null && !pluginActive && !ids.has(record.activeProfileId))
      ) {
        throw new Error('Invalid profile references');
      }
      if (profiles.some((profile) => !validModelList(profile.models, profile.defaultOfferingId))) {
        throw new Error('Invalid profile models');
      }
      const active = profiles.find((profile) => profile.profileId === record.activeProfileId);
      const activeOfferingId =
        record.version === 2 ? (active?.defaultOfferingId ?? null) : record.activeOfferingId;
      if (pluginActive) {
        if (
          !isPluginModelId(activeOfferingId) ||
          parsePluginModelOfferingId(activeOfferingId)?.providerId !== record.activeProfileId
        ) {
          throw new Error('Invalid active plugin model reference');
        }
      } else if (
        active === undefined
          ? activeOfferingId !== null
          : !active.models.some((model) => model.offeringId === activeOfferingId)
      ) {
        throw new Error('Invalid active model reference');
      }
      return {
        version: 5,
        activeProfileId: record.activeProfileId,
        activeOfferingId,
        profiles,
        ...(record.version === 5 && record.pluginProfiles
          ? { pluginProfiles: record.pluginProfiles }
          : {}),
        ...((record.version === 4 || record.version === 5) && record.teamReplyModels
          ? { teamReplyModels: record.teamReplyModels }
          : {}),
      };
    } catch {
      throw new ModelSettingsError(
        'model-settings-corrupt',
        '本地模型设置无法识别，请重新配置模型',
      );
    }
  };

  const decrypt = (value: PersistedProfile): string => {
    if (!options.storage.isEncryptionAvailable()) {
      throw new ModelSettingsError(
        'secure-storage-unavailable',
        '系统密钥保护当前不可用，无法读取模型密钥',
      );
    }
    try {
      return options.storage.decryptString(Buffer.from(value.encryptedApiKey, 'base64'));
    } catch {
      throw new ModelSettingsError('model-key-unavailable', '无法解密已保存的模型密钥，请重新配置');
    }
  };

  const write = async (value: PersistedModelSettings): Promise<void> => {
    const temporaryPath = `${options.filePath}.${randomUUID()}.tmp`;
    try {
      await mkdir(dirname(options.filePath), { recursive: true });
      await writeFile(temporaryPath, JSON.stringify(value), { encoding: 'utf8', mode: 0o600 });
      await rename(temporaryPath, options.filePath);
    } catch {
      await rm(temporaryPath, { force: true }).catch(() => {});
      throw new ModelSettingsError('model-settings-write-failed', '无法保存本地模型设置');
    }
  };

  return {
    async getView(): Promise<ModelSettingsView> {
      await pendingMutations;
      return toView(await read());
    },
    async getPluginProfiles(): Promise<PersistedPluginProfile[]> {
      await pendingMutations;
      const value = await read();
      return value?.pluginProfiles?.map((entry) => ({ ...entry })) ?? [];
    },
    selectPluginProfile(profileId: string, offeringId: string): Promise<ModelSettingsView> {
      return mutate(async () => {
        const parsedProfile = profileIdSchema.safeParse(profileId);
        const parsedOffering = offeringIdSchema.safeParse(offeringId);
        if (
          !parsedProfile.success ||
          !parsedOffering.success ||
          !isPluginModelId(parsedProfile.data) ||
          parsePluginModelOfferingId(parsedOffering.data)?.providerId !== parsedProfile.data
        ) {
          throw new ModelSettingsError('invalid-model-settings', '插件模型服务或模型编号无效');
        }
        const value: PersistedModelSettings = (await read()) ?? {
          version: 5,
          activeProfileId: null,
          activeOfferingId: null,
          profiles: [],
        };
        const pluginProfiles = (value.pluginProfiles ?? []).filter(
          (entry) => entry.profileId !== parsedProfile.data,
        );
        pluginProfiles.push({
          profileId: parsedProfile.data,
          defaultOfferingId: parsedOffering.data,
        });
        const persisted: PersistedModelSettings = {
          ...value,
          version: 5,
          activeProfileId: parsedProfile.data,
          activeOfferingId: parsedOffering.data,
          pluginProfiles,
        };
        await write(persisted);
        return toView(persisted);
      });
    },
    setPluginDefaultModel(profileId: string, offeringId: string): Promise<ModelSettingsView> {
      return mutate(async () => {
        const parsedProfile = profileIdSchema.safeParse(profileId);
        const parsedOffering = offeringIdSchema.safeParse(offeringId);
        if (
          !parsedProfile.success ||
          !parsedOffering.success ||
          !isPluginModelId(parsedProfile.data) ||
          parsePluginModelOfferingId(parsedOffering.data)?.providerId !== parsedProfile.data
        ) {
          throw new ModelSettingsError('invalid-model-settings', '插件模型服务或模型编号无效');
        }
        const value: PersistedModelSettings = (await read()) ?? {
          version: 5,
          activeProfileId: null,
          activeOfferingId: null,
          profiles: [],
        };
        const pluginProfiles = (value.pluginProfiles ?? []).filter(
          (entry) => entry.profileId !== parsedProfile.data,
        );
        pluginProfiles.push({
          profileId: parsedProfile.data,
          defaultOfferingId: parsedOffering.data,
        });
        const isCurrentlyActive = value.activeProfileId === parsedProfile.data;
        const persisted: PersistedModelSettings = {
          ...value,
          version: 5,
          ...(isCurrentlyActive ? { activeOfferingId: parsedOffering.data } : {}),
          pluginProfiles,
        };
        await write(persisted);
        return toView(persisted);
      });
    },
    async getTeamReplyModel(characterId: string): Promise<TeamReplyModelSelection | null> {
      await pendingMutations;
      const value = await read();
      return (
        value?.teamReplyModels?.find((entry) => entry.characterId === characterId)?.selection ??
        null
      );
    },
    setTeamReplyModel(
      characterId: string,
      selection: TeamReplyModelSelection | null,
      validate: (view: ModelSettingsView, selected: TeamReplyModelSelection) => Promise<void>,
    ): Promise<TeamReplyModelSelection | null> {
      return mutate(async () => {
        const value = await read();
        if (selection) await validate(toView(value), selection);
        if (!value && !selection) return null;
        const base: PersistedModelSettings = value ?? {
          version: 5,
          activeProfileId: null,
          activeOfferingId: null,
          profiles: [],
        };
        const teamReplyModels = (base.teamReplyModels ?? []).filter(
          (entry) => entry.characterId !== characterId,
        );
        if (selection) teamReplyModels.push({ characterId, selection });
        await write({ ...base, version: 5, teamReplyModels });
        return selection;
      });
    },
    async getConnection(selection?: { profileId: string; offeringId: string }) {
      await pendingMutations;
      const value = await read();
      const active = value?.profiles.find(
        (profile) => profile.profileId === (selection?.profileId ?? value.activeProfileId),
      );
      const selectedModel = active?.models.find(
        (model) => model.offeringId === (selection?.offeringId ?? value?.activeOfferingId),
      );
      if (!active || !selectedModel)
        throw new ModelSettingsError('model-not-configured', '请先配置并选用模型服务');
      const baseURL = savedBaseURL(active);
      return {
        offeringId: selectedModel.offeringId,
        protocol: active.protocol,
        apiKey: decrypt(active),
        ...(baseURL === undefined ? {} : { baseURL }),
        settings: { ...selectedModel.settings },
        ...(selectedModel.metadata?.contextWindow === undefined
          ? {}
          : { contextWindow: selectedModel.metadata.contextWindow }),
        ...(selectedModel.metadata?.input?.image === undefined
          ? {}
          : { imageInputEnabled: selectedModel.metadata.input.image }),
        ...(selectedModel.metadata?.nativeWebSearch === undefined
          ? {}
          : { nativeWebSearch: selectedModel.metadata.nativeWebSearch }),
        ...(selectedModel.metadata?.reasoning === undefined
          ? {}
          : { reasoningOverride: structuredClone(selectedModel.metadata.reasoning) }),
      };
    },
    save(
      input: SaveModelSettingsInput,
      validateCurrent?: (view: ModelSettingsView) => void,
    ): Promise<ModelSettingsView> {
      return mutate(async () => {
        const parsed = saveInputSchema.safeParse(input);
        if (!parsed.success)
          throw new ModelSettingsError('invalid-model-settings', '模型设置字段无效');
        const {
          providerId,
          protocol,
          defaultOfferingId,
          profileId,
          apiKey: enteredApiKey,
        } = parsed.data;
        // 新保存的百炼中国站 Chat 即使清空地址，也要固化当前预设，和历史缺省值区分。
        const baseURL =
          normalizeBaseURL(parsed.data.baseURL) ??
          (isBailianPlanChat(providerId, protocol)
            ? getProvider(providerId)?.protocolBaseURLs?.[protocol]
            : undefined);
        const models = parsed.data.models.map(normalizeProfileModel);
        if (!validModelList(models, defaultOfferingId)) {
          throw new ModelSettingsError(
            'invalid-model-settings',
            '模型列表不能重复，默认模型必须属于列表',
          );
        }
        const value: PersistedModelSettings = (await read()) ?? {
          version: 5,
          activeProfileId: null,
          activeOfferingId: null,
          profiles: [],
        };
        if (
          (profileId !== undefined && isPluginModelId(profileId)) ||
          isPluginModelId(providerId) ||
          models.some((model) => isPluginModelId(model.offeringId))
        ) {
          throw new ModelSettingsError('invalid-model-settings', '插件托管模型档案不支持手动编辑');
        }
        validateCurrent?.(toView(value));
        const existing =
          profileId === undefined
            ? undefined
            : value.profiles.find((profile) => profile.profileId === profileId);
        if (profileId !== undefined && !existing) {
          throw new ModelSettingsError('model-profile-not-found', '模型服务已不存在，请刷新设置');
        }
        const apiKey = enteredApiKey?.trim() || (existing ? decrypt(existing) : '');
        if (!apiKey) throw new ModelSettingsError('api-key-required', '请输入模型接口密钥');
        if (!options.storage.isEncryptionAvailable()) {
          throw new ModelSettingsError(
            'secure-storage-unavailable',
            '系统密钥保护当前不可用，不能保存模型密钥',
          );
        }
        let encryptedApiKey: Buffer;
        try {
          encryptedApiKey = options.storage.encryptString(apiKey);
        } catch {
          throw new ModelSettingsError(
            'model-key-encryption-failed',
            '系统无法保护模型密钥，请稍后重试',
          );
        }
        const profile: PersistedProfile = {
          profileId: existing?.profileId ?? randomUUID(),
          name: parsed.data.name ?? existing?.name ?? providerId,
          providerId,
          protocol,
          defaultOfferingId,
          models,
          encryptedApiKey: encryptedApiKey.toString('base64'),
          ...(baseURL === undefined ? {} : { baseURL }),
        };
        const makeActive =
          parsed.data.makeActive ?? (!value.activeProfileId && value.profiles.length === 0);
        const deactivateCurrent =
          parsed.data.makeActive === false &&
          existing?.profileId === value.activeProfileId &&
          existing?.protocol !== protocol;
        const activeProfileId = deactivateCurrent
          ? null
          : makeActive
            ? profile.profileId
            : value.activeProfileId;
        const activeOfferingId =
          activeProfileId === null
            ? null
            : activeProfileId === profile.profileId
              ? value.activeProfileId === profile.profileId &&
                models.some((model) => model.offeringId === value.activeOfferingId)
                ? value.activeOfferingId
                : defaultOfferingId
              : value.activeOfferingId;
        const persisted: PersistedModelSettings = {
          ...value,
          activeProfileId,
          activeOfferingId,
          profiles: existing
            ? value.profiles.map((item) => (item.profileId === profile.profileId ? profile : item))
            : [...value.profiles, profile],
        };
        await write(persisted);
        return toView(persisted);
      });
    },
    selectProfile(
      profileId: string,
      offeringId?: string,
      validateCurrent?: (view: ModelSettingsView) => void,
    ): Promise<ModelSettingsView> {
      return mutate(async () => {
        const parsed = profileIdSchema.safeParse(profileId);
        if (!parsed.success)
          throw new ModelSettingsError('invalid-model-settings', '模型服务编号无效');
        const selectedOffering = offeringIdSchema.optional().safeParse(offeringId);
        if (!selectedOffering.success)
          throw new ModelSettingsError('invalid-model-settings', '模型编号无效');
        const value = await read();
        validateCurrent?.(toView(value));
        const profile = value?.profiles.find((item) => item.profileId === parsed.data);
        if (!value || !profile) {
          throw new ModelSettingsError('model-profile-not-found', '模型服务已不存在，请刷新设置');
        }
        const activeOfferingId = selectedOffering.data ?? profile.defaultOfferingId;
        if (!profile.models.some((model) => model.offeringId === activeOfferingId)) {
          throw new ModelSettingsError(
            'model-profile-model-not-found',
            '所选模型不属于这个模型服务',
          );
        }
        const persisted = { ...value, activeProfileId: parsed.data, activeOfferingId };
        await write(persisted);
        return toView(persisted);
      });
    },
    removeProfile(profileId: string): Promise<ModelSettingsView> {
      return mutate(async () => {
        const parsed = profileIdSchema.safeParse(profileId);
        if (!parsed.success)
          throw new ModelSettingsError('invalid-model-settings', '模型服务编号无效');
        if (isPluginModelId(parsed.data))
          throw new ModelSettingsError(
            'invalid-model-settings',
            '插件托管模型档案请在插件管理中停用或卸载',
          );
        const value = await read();
        if (!value?.profiles.some((profile) => profile.profileId === parsed.data)) {
          throw new ModelSettingsError('model-profile-not-found', '模型服务已不存在，请刷新设置');
        }
        const persisted: PersistedModelSettings = {
          ...value,
          activeProfileId: value.activeProfileId === parsed.data ? null : value.activeProfileId,
          activeOfferingId: value.activeProfileId === parsed.data ? null : value.activeOfferingId,
          profiles: value.profiles.filter((profile) => profile.profileId !== parsed.data),
        };
        await write(persisted);
        return toView(persisted);
      });
    },
    clear(): Promise<void> {
      return mutate(async () => {
        try {
          await rm(options.filePath, { force: true });
        } catch {
          throw new ModelSettingsError('model-settings-write-failed', '无法清除本地模型设置');
        }
      });
    },
    dispose(): Promise<void> {
      acceptingMutations = false;
      disposal ??= pendingMutations;
      return disposal;
    },
  };
}
