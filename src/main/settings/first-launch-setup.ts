import { randomUUID } from 'node:crypto';
import type { CharacterMarketSource } from '../../shared/contracts/character-market.ts';
import {
  completeFirstLaunchSchema,
  type CompleteFirstLaunchInput,
  type FirstLaunchState,
} from '../../shared/contracts/first-launch.ts';
import type {
  MemorySelection,
  MemorySettings,
  MemorySettingsInput,
} from '../../shared/contracts/memory.ts';
import type { PermissionMode } from '../../shared/contracts/workspaces.ts';
import { FirstLaunchError, type openFirstLaunchState } from './first-launch-state.ts';
import type { createAppearanceSettingsStore } from './appearance-settings-store.ts';
import type { createUserProfileStore } from './user-profile-store.ts';

export function createFirstLaunchSetup(options: {
  state: Awaited<ReturnType<typeof openFirstLaunchState>>;
  profile: Pick<
    ReturnType<typeof createUserProfileStore>,
    'patch' | 'writeAvatar' | 'removeAvatar'
  >;
  appearance: Pick<ReturnType<typeof createAppearanceSettingsStore>, 'patch'>;
  startBackend(): Promise<void>;
  getMemorySettings(): Promise<MemorySettings>;
  getMemoryFingerprint(selection: MemorySelection): Promise<string | undefined>;
  saveMemorySettings(input: MemorySettingsInput): Promise<unknown>;
  saveMarketSource(source: CharacterMarketSource): Promise<unknown>;
  savePermission(mode: PermissionMode): Promise<unknown>;
}) {
  let accepting = true;
  let mutation: Promise<FirstLaunchState> | undefined;
  let avatar: { token: string; png: Buffer; isCurrent: () => boolean } | undefined;

  function canChooseAvatar() {
    return accepting && !mutation && options.state.get().status === 'pending';
  }

  function finish(operation: () => Promise<FirstLaunchState>): Promise<FirstLaunchState> {
    const state = options.state.get();
    if (state.status !== 'pending') return Promise.resolve(state);
    if (!accepting)
      return Promise.reject(new FirstLaunchError('first-launch-closed', '首次配置正在关闭'));
    if (mutation)
      return Promise.reject(new FirstLaunchError('first-launch-busy', '首次配置正在保存'));
    const result = Promise.resolve().then(operation);
    mutation = result;
    return result
      .then((next) => {
        avatar = undefined;
        return next;
      })
      .finally(() => {
        mutation = undefined;
      });
  }

  async function saveMemory(input: NonNullable<CompleteFirstLaunchInput['memory']>) {
    let current = await options.getMemorySettings();
    if (!input.enabled && !current.enabled) return;
    if (
      input.enabled &&
      current.enabled &&
      current.modelSelection?.profileId === input.modelSelection.profileId &&
      current.modelSelection.offeringId === input.modelSelection.offeringId &&
      current.modelFingerprint === (await options.getMemoryFingerprint(input.modelSelection))
    ) {
      // A prior attempt may already have saved memory before another setting failed.
      // Check the revision again after resolving the connection to honor concurrent edits.
      const latest = await options.getMemorySettings();
      if (latest.revision === current.revision) return;
      current = latest;
    }
    await options.saveMemorySettings({
      requestKey: randomUUID(),
      expectedRevision: current.revision,
      enabled: input.enabled,
      modelSelection: input.enabled ? input.modelSelection : current.modelSelection,
      profileEnabled: current.profileEnabled,
      workspaceEnabled: current.workspaceEnabled,
      characterEnabled: current.characterEnabled,
      pluginsEnabled: current.pluginsEnabled,
    });
  }

  return {
    get: options.state.get,
    canChooseAvatar,
    stageAvatar(png: Buffer, isCurrent: () => boolean): string | undefined {
      if (!canChooseAvatar() || !isCurrent()) return undefined;
      const token = randomUUID();
      avatar = { token, png, isCurrent };
      return token;
    },
    complete(raw: unknown, isCurrent: () => boolean): Promise<FirstLaunchState> {
      return finish(async () => {
        const result = completeFirstLaunchSchema.safeParse(raw);
        if (!result.success)
          throw new FirstLaunchError('first-launch-invalid-input', '首次配置字段无效');
        const input = result.data;
        const draft = input.avatar?.action === 'use' ? avatar : undefined;
        if (input.avatar?.action === 'use') {
          if (!draft || draft.token !== input.avatar.token || !draft.isCurrent())
            throw new FirstLaunchError('first-launch-avatar-expired', '请重新选择头像');
        }
        if (input.memory || input.marketSource || input.permissionMode)
          await options.startBackend();
        if (!isCurrent())
          throw new FirstLaunchError('first-launch-request-expired', '首次配置请求已失效');

        if (input.memory) await saveMemory(input.memory);
        if (input.profile) await options.profile.patch(input.profile);
        if (input.appearance) await options.appearance.patch(input.appearance);
        if (draft) await options.profile.writeAvatar(draft.png);
        if (input.avatar?.action === 'clear') await options.profile.removeAvatar();
        if (input.marketSource) await options.saveMarketSource(input.marketSource);
        if (input.permissionMode) await options.savePermission(input.permissionMode);
        return options.state.finish(
          input.interfaceLanguage
            ? { status: 'completed', interfaceLanguage: input.interfaceLanguage }
            : { status: 'completed' },
          isCurrent,
        );
      });
    },
    skip(isCurrent: () => boolean): Promise<FirstLaunchState> {
      return finish(() => {
        if (!isCurrent())
          throw new FirstLaunchError('first-launch-request-expired', '首次配置请求已失效');
        return options.state.finish({ status: 'skipped' }, isCurrent);
      });
    },
    async dispose(): Promise<void> {
      accepting = false;
      avatar = undefined;
      await mutation?.catch(() => {});
    },
  };
}
