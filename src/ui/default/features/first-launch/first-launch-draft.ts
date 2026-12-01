import type {
  AccentColorId,
  ProcessAnimation,
  ProcessDensity,
} from '../../../../shared/contracts/appearance.ts';
import type { CharacterMarketSource } from '../../../../shared/contracts/character-market.ts';
import type { CompleteFirstLaunchInput } from '../../../../shared/contracts/first-launch.ts';
import type { InterfaceLanguage } from '../../../../shared/contracts/interface-language.ts';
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
  accentColorId: Exclude<AccentColorId, 'custom'> | null;
  processDensity: ProcessDensity | null;
  processAnimation: ProcessAnimation | null;
  permissionMode: PermissionMode | null;
  marketSource: CharacterMarketSource | null;
}

/** 字段为 null 表示尚未读到当前值：控件保持禁用，提交时省略以沿用已保存设置。 */
export function buildFirstLaunchInput(draft: FirstLaunchDraft): CompleteFirstLaunchInput {
  const input: CompleteFirstLaunchInput = {};
  if (draft.interfaceLanguageChosen) input.interfaceLanguage = draft.interfaceLanguage;
  if (draft.profile) input.profile = { ...draft.profile };
  if (draft.accentColorId || draft.processDensity || draft.processAnimation)
    input.appearance = {
      ...(draft.accentColorId ? { accentColorId: draft.accentColorId } : {}),
      ...(draft.processDensity ? { processDensity: draft.processDensity } : {}),
      ...(draft.processAnimation ? { processAnimation: draft.processAnimation } : {}),
    };
  if (draft.avatar.action === 'use') input.avatar = { action: 'use', token: draft.avatar.token };
  else if (draft.avatar.action === 'clear') input.avatar = { action: 'clear' };
  if (draft.permissionMode) input.permissionMode = draft.permissionMode;
  if (draft.marketSource) input.marketSource = draft.marketSource;
  return input;
}

/** 提交失败后的界面处理，对应交接文档的错误码表。 */
export type FirstLaunchFailure =
  'invalid-input' | 'avatar-expired' | 'reread-state' | 'closed' | 'state-write' | 'save';

export function classifyFirstLaunchFailure(code: string): FirstLaunchFailure {
  switch (code) {
    case 'first-launch-invalid-input':
      return 'invalid-input';
    case 'first-launch-avatar-expired':
      return 'avatar-expired';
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

export const FIRST_LAUNCH_STEPS = ['profile', 'interface', 'work'] as const;
