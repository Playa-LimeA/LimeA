import type { UserProfile } from './contracts/user-profile.ts';

export type ReplyLocale = Exclude<UserProfile['replyLanguage'], 'auto'>;

export function detectReplyLocale(text: string): ReplyLocale {
  const hanCount = text.match(/[\u3400-\u9fff]/gu)?.length ?? 0;
  const latinCount = text.match(/[A-Za-z]/g)?.length ?? 0;
  return hanCount > 0 && hanCount / (hanCount + latinCount) >= 0.12 ? 'zh-CN' : 'en-US';
}
