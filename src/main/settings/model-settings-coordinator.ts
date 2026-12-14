import type { ChatModelConnection } from '../../application/conversations/chat-service.ts';
import type {
  ModelServiceProfile,
  ModelSettingsView,
  SaveModelSettingsInput,
} from '../../shared/contracts/chat.ts';
import {
  isPluginModelId,
  type PluginModelProviderSnapshot,
  type ResolvedPluginModelConnection,
} from '../../shared/contracts/plugin-model-providers.ts';
import type { TeamReplyModelSelection } from '../../shared/contracts/team-direct.ts';
import { ModelSettingsError, type createModelSettingsStore } from './model-settings-store.ts';

type ModelSettingsStore = ReturnType<typeof createModelSettingsStore>;

export interface PluginModelProviderClient {
  listSnapshots(options?: { skipStart?: boolean }): Promise<PluginModelProviderSnapshot[]>;
  refresh(providerId: string): Promise<PluginModelProviderSnapshot | null>;
  resolveConnection(offeringId: string): Promise<ResolvedPluginModelConnection | null>;
}

function projectPluginProfile(
  snapshot: PluginModelProviderSnapshot,
  savedDefaultOfferingId?: string,
): ModelServiceProfile {
  const models = snapshot.models.map((model) => ({
    offeringId: model.offeringId,
    settings: {},
  }));
  const preferredDefault =
    savedDefaultOfferingId && models.some((m) => m.offeringId === savedDefaultOfferingId)
      ? savedDefaultOfferingId
      : (models[0]?.offeringId ?? '');
  return {
    profileId: snapshot.profileId,
    name: snapshot.name,
    providerId: snapshot.providerId,
    protocol: snapshot.connection.protocol,
    defaultOfferingId: preferredDefault,
    models,
    baseURL: snapshot.connection.baseURL,
    source: 'plugin',
    pluginId: snapshot.pluginId,
    ...(snapshot.iconUrl ? { iconUrl: snapshot.iconUrl } : {}),
    connectionStatus: snapshot.connection.status,
    ...(snapshot.connection.reason ? { connectionReason: snapshot.connection.reason } : {}),
  };
}

/**
 * 主进程统一模型设置协调层：组合本地静态档案（model-profile.json）与后台插件模型渠道快照，
 * 让所有主进程消费点（聊天、团队、游戏中心、定时任务、模型辅助、设置页）共享同一套解析口径。
 */
export function createModelSettingsCoordinator(options: {
  store: ModelSettingsStore;
  pluginProviders: PluginModelProviderClient;
}) {
  const { store, pluginProviders } = options;

  async function readSnapshots(allowFallback = false): Promise<PluginModelProviderSnapshot[]> {
    try {
      return await pluginProviders.listSnapshots({ skipStart: allowFallback });
    } catch {
      return [];
    }
  }

  function mergeView(
    baseView: ModelSettingsView,
    savedPluginProfiles: { profileId: string; defaultOfferingId?: string | undefined }[],
    snapshots: PluginModelProviderSnapshot[],
  ): ModelSettingsView {
    const preferenceById = new Map(
      savedPluginProfiles.map((entry) => [entry.profileId, entry.defaultOfferingId]),
    );
    const managedProfiles = snapshots
      .filter((snapshot) => snapshot.managedProfile)
      .map((snapshot) => projectPluginProfile(snapshot, preferenceById.get(snapshot.profileId)));
    const profiles = [...baseView.profiles, ...managedProfiles];
    if (!isPluginModelId(baseView.activeProfileId)) {
      return { ...baseView, profiles };
    }
    const activePlugin = managedProfiles.find(
      (profile) => profile.profileId === baseView.activeProfileId,
    );
    const activeModel = activePlugin?.models.find(
      (model) => model.offeringId === baseView.offeringId,
    );
    const isReady = activePlugin?.connectionStatus === 'ready' && activeModel !== undefined;
    return {
      ...baseView,
      configured: isReady,
      offeringId: isReady ? activeModel.offeringId : baseView.offeringId,
      baseURL: isReady ? activePlugin.baseURL : null,
      settings: {},
      profiles,
    };
  }

  async function getView(readOptions?: {
    allowBackendFallback?: boolean;
  }): Promise<ModelSettingsView> {
    const [baseView, savedPluginProfiles, snapshots] = await Promise.all([
      store.getView(),
      store.getPluginProfiles(),
      readSnapshots(readOptions?.allowBackendFallback ?? false),
    ]);
    return mergeView(baseView, savedPluginProfiles, snapshots);
  }

  return {
    getView,
    getTeamReplyModel: store.getTeamReplyModel,
    async setTeamReplyModel(
      characterId: string,
      selection: TeamReplyModelSelection | null,
      validate: (view: ModelSettingsView, selected: TeamReplyModelSelection) => Promise<void>,
    ): Promise<TeamReplyModelSelection | null> {
      const mergedView = selection ? await getView() : null;
      if (selection && mergedView) {
        await validate(mergedView, selection);
      }
      return store.setTeamReplyModel(characterId, selection, async () => {});
    },
    async getConnection(selection?: {
      profileId: string;
      offeringId: string;
    }): Promise<ChatModelConnection> {
      const currentView = selection ? null : await store.getView();
      const targetProfileId = selection?.profileId ?? currentView?.activeProfileId ?? null;
      if (isPluginModelId(targetProfileId)) {
        const targetOfferingId = selection?.offeringId ?? currentView?.offeringId ?? null;
        if (!targetOfferingId || !isPluginModelId(targetOfferingId)) {
          throw new ModelSettingsError('model-not-configured', '请先配置并选用模型服务');
        }
        const resolved = await pluginProviders.resolveConnection(targetOfferingId);
        if (!resolved || resolved.profileId !== targetProfileId) {
          throw new ModelSettingsError(
            'model-not-configured',
            '插件模型服务当前不可用，请确认本机网关已启动并刷新模型列表',
          );
        }
        return {
          offeringId: resolved.offeringId,
          protocol: resolved.protocol,
          apiKey: resolved.apiKey,
          baseURL: resolved.baseURL,
          settings: {},
          imageInputEnabled: resolved.dynamicModel.imageInput,
          dynamicModel: resolved.dynamicModel,
        };
      }
      return store.getConnection(selection);
    },
    async save(
      input: SaveModelSettingsInput,
      validateCurrent?: (view: ModelSettingsView) => void,
    ): Promise<ModelSettingsView> {
      await store.save(input, validateCurrent);
      return getView();
    },
    async selectProfile(
      profileId: string,
      offeringId?: string,
      validateCurrent?: (view: ModelSettingsView) => void,
    ): Promise<ModelSettingsView> {
      if (isPluginModelId(profileId)) {
        const currentView = await getView();
        validateCurrent?.(currentView);
        const profile = currentView.profiles.find((item) => item.profileId === profileId);
        if (!profile) {
          throw new ModelSettingsError('model-profile-not-found', '模型服务已不存在，请刷新设置');
        }
        const chosenOfferingId = offeringId?.trim() || profile.defaultOfferingId;
        if (
          profile.connectionStatus !== 'ready' ||
          !chosenOfferingId ||
          !profile.models.some((model) => model.offeringId === chosenOfferingId)
        ) {
          throw new ModelSettingsError(
            'model-profile-model-not-found',
            '插件模型服务未就绪或所选模型不可用，请先刷新模型列表',
          );
        }
        await store.selectPluginProfile(profileId, chosenOfferingId);
        return getView();
      }
      await store.selectProfile(profileId, offeringId, validateCurrent);
      return getView();
    },
    async removeProfile(profileId: string): Promise<ModelSettingsView> {
      await store.removeProfile(profileId);
      return getView();
    },
    async refreshPluginProvider(providerId: string): Promise<ModelSettingsView> {
      await pluginProviders.refresh(providerId);
      return getView();
    },
    async setPluginDefaultModel(profileId: string, offeringId: string): Promise<ModelSettingsView> {
      const currentView = await getView();
      const profile = currentView.profiles.find(
        (item) => item.profileId === profileId && item.source === 'plugin',
      );
      if (!profile) {
        throw new ModelSettingsError('model-profile-not-found', '模型服务已不存在，请刷新设置');
      }
      const chosenOfferingId = offeringId.trim();
      if (
        !chosenOfferingId ||
        !profile.models.some((model) => model.offeringId === chosenOfferingId)
      ) {
        throw new ModelSettingsError(
          'model-profile-model-not-found',
          '所选模型不属于这个模型服务，请刷新模型列表',
        );
      }
      await store.setPluginDefaultModel(profileId, chosenOfferingId);
      return getView();
    },
    clear: store.clear,
    dispose: store.dispose,
  };
}

export type ModelSettingsCoordinator = ReturnType<typeof createModelSettingsCoordinator>;
