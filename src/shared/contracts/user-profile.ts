import { z } from 'zod';

const optionalText = (max: number) => z.string().trim().max(max);

const dateSchema = z.string().refine((value) => {
  if (value === '') return true;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
});

export const userProfileSchema = z
  .object({
    nickname: optionalText(64),
    gender: z.enum(['unspecified', 'male', 'female']),
    callPreference: optionalText(128),
    birthday: dateSchema,
    defaultCity: optionalText(128),
    // Read legacy data written before the time-zone field was removed, then drop it.
    timezone: optionalText(96).optional(),
    replyLanguage: z.enum(['auto', 'zh-CN', 'en-US']),
  })
  .strict()
  .transform(({ timezone: _timezone, ...profile }) => profile);

export type UserProfile = z.infer<typeof userProfileSchema>;

/** 选择头像的结果：取消和各类失败要能区分，界面才能给出准确提示，而不是笼统报错。 */
export type ChooseAvatarResult =
  | { status: 'selected'; avatarUrl: string }
  | { status: 'canceled' }
  | { status: 'too-large' }
  | { status: 'unsupported' };

export const DEFAULT_USER_PROFILE: UserProfile = {
  nickname: '',
  gender: 'unspecified',
  callPreference: '',
  birthday: '',
  defaultCity: '',
  replyLanguage: 'auto',
};
