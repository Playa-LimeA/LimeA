/** 选择图片只返回草稿，具体功能自行决定何时保存。 */
export type ChooseAvatarResult =
  | { status: 'selected'; avatarUrl: string }
  | { status: 'canceled' }
  | { status: 'too-large' }
  | { status: 'unsupported' };

export const AVATAR_SOURCE_MAX_BYTES = 5 * 1024 * 1024;
// 与两段最大长度的提示词一起保存时，仍须落在角色配置的 1 MB 行上限内。
export const AVATAR_IMAGE_MAX_BYTES = 160 * 1024;
