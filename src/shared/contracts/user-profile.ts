import { z } from 'zod';

const optionalText = (max: number) => z.string().trim().max(max);

const dateSchema = z.string().refine((value) => {
  if (value === '') return true;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
});

const profileFields = {
  nickname: optionalText(64),
  gender: z.enum(['unspecified', 'male', 'female']),
  callPreference: optionalText(128),
  replyLanguage: z.enum(['auto', 'zh-CN', 'en-US']),
};

export const firstLaunchProfileSchema = z.strictObject(profileFields).partial();
export type FirstLaunchProfileInput = z.infer<typeof firstLaunchProfileSchema>;

export const userProfileSchema = z
  .object({
    ...profileFields,
    birthday: dateSchema,
    defaultCity: optionalText(128),
    // Read legacy data written before the time-zone field was removed, then drop it.
    timezone: optionalText(96).optional(),
  })
  .strict()
  .transform(({ timezone: _timezone, ...profile }) => profile);

export type UserProfile = z.infer<typeof userProfileSchema>;

export type { ChooseAvatarResult } from './avatars';

/** 选择立绘封面的结果；选中后主进程已保存，coverUrl 是 3:4 WebP data URL。 */
export type ChooseCoverResult =
  | { status: 'selected'; coverUrl: string }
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
