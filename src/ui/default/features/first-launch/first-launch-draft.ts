import type { ProcessAnimation, ProcessDensity } from '../../../../shared/contracts/appearance.ts';
import type { CharacterMarketSource } from '../../../../shared/contracts/character-market.ts';
import type { CompleteFirstLaunchInput } from '../../../../shared/contracts/first-launch.ts';
import type { InterfaceLanguage } from '../../../../shared/contracts/interface-language.ts';
import type { MemorySelection } from '../../../../shared/contracts/memory.ts';
import type { UserProfile } from '../../../../shared/contracts/user-profile.ts';
import type { PermissionMode } from '../../../../shared/contracts/workspaces.ts';

export type FirstLaunchProfileDraft = Pick<
  UserProfile,
  'nickname' | 'callPreference' | 'gender' | 'replyLanguage'
>;

/** 头像草稿：沿用已保存头像、使用刚选的图片，或清除已保存头像。 */
export type FirstLaunchAvatarDraft =
  { action: 'keep' } | { action: 'use'; token: string; url: string } | { action: 'clear' };

export interface FirstLaunchDraft {
  interfaceLanguage: InterfaceLanguage;
  interfaceLanguageChosen: boolean;
  profile: FirstLaunchProfileDraft | null;
  avatar: FirstLaunchAvatarDraft;
  processDensity: ProcessDensity | null;
  processAnimation: ProcessAnimation | null;
  permissionMode: PermissionMode | null;
  marketSource: CharacterMarketSource | null;
  memory: { enabled: boolean; modelSelection: MemorySelection | null } | null;
}

/** 字段为 null 表示尚未读到当前值：控件保持禁用，提交时省略以沿用已保存设置。 */
export function buildFirstLaunchInput(draft: FirstLaunchDraft): CompleteFirstLaunchInput {
  const input: CompleteFirstLaunchInput = {};
  if (draft.interfaceLanguageChosen) input.interfaceLanguage = draft.interfaceLanguage;
  if (draft.profile) input.profile = { ...draft.profile };
  if (draft.processDensity || draft.processAnimation)
    input.appearance = {
      ...(draft.processDensity ? { processDensity: draft.processDensity } : {}),
      ...(draft.processAnimation ? { processAnimation: draft.processAnimation } : {}),
    };
  if (draft.avatar.action === 'use') input.avatar = { action: 'use', token: draft.avatar.token };
  else if (draft.avatar.action === 'clear') input.avatar = { action: 'clear' };
  if (draft.permissionMode) input.permissionMode = draft.permissionMode;
  if (draft.marketSource) input.marketSource = draft.marketSource;
  if (draft.memory)
    input.memory =
      draft.memory.enabled && draft.memory.modelSelection
        ? { enabled: true, modelSelection: draft.memory.modelSelection }
        : { enabled: false };
  return input;
}

/** 开启记忆却没有选整理模型时不能提交。 */
export function canSubmitFirstLaunch(draft: FirstLaunchDraft): boolean {
  return !draft.memory?.enabled || draft.memory.modelSelection !== null;
}

/** 提交失败后的界面处理，对应交接文档的错误码表。 */
export type FirstLaunchFailure =
  | 'invalid-input'
  | 'avatar-expired'
  | 'memory-model'
  | 'memory-conflict'
  | 'reread-state'
  | 'closed'
  | 'state-write'
  | 'save';

export function classifyFirstLaunchFailure(code: string): FirstLaunchFailure {
  switch (code) {
    case 'first-launch-invalid-input':
      return 'invalid-input';
    case 'first-launch-avatar-expired':
      return 'avatar-expired';
    case 'memory-connection-changed':
      return 'memory-model';
    case 'memory-version-conflict':
      return 'memory-conflict';
    case 'first-launch-busy':
    case 'first-launch-request-expired':
      return 'reread-state';
    case 'first-launch-closed':
      return 'closed';
    case 'first-launch-state-write-failed':
      return 'state-write';
    default:
      return 'save';
  }
}

export const FIRST_LAUNCH_STEPS = ['profile', 'interface', 'work', 'memory'] as const;
export type FirstLaunchStep = (typeof FIRST_LAUNCH_STEPS)[number];

/** 提交失败后回到需要用户处理的步骤；其余错误留在当前步骤。 */
export function stepForFailure(failure: FirstLaunchFailure): FirstLaunchStep | null {
  if (failure === 'avatar-expired') return 'profile';
  if (failure === 'memory-model' || failure === 'memory-conflict') return 'memory';
  return null;
}
